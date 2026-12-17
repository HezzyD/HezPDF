import type {
  DocumentPrintMarginSettings,
  PrintMarginEdge,
  PrintMarginLinkState,
  PrintMarginSidesIn,
  PrintMarginSource,
} from '../types/pdf';

export type {
  DocumentPrintMarginSettings,
  PrintMarginEdge,
  PrintMarginLinkState,
  PrintMarginSidesIn,
  PrintMarginSource,
};

export interface ActivePrinterMarginInfo {
  printerName?: string | null;
  hardwareMarginIn?: Partial<PrintMarginSidesIn> | null;
  printerMarginIn?: number | null;
  userOverrodePrinterMargin?: boolean;
}

export const DEFAULT_PRINTABLE_MARGIN_IN = 0.18;

export const DEFAULT_CUSTOM_PRINT_MARGINS_IN: PrintMarginSidesIn = {
  top: 0.25,
  right: 0.25,
  bottom: 0.25,
  left: 0.25,
};

export const DEFAULT_DOCUMENT_PRINT_MARGIN_SETTINGS: DocumentPrintMarginSettings = {
  source: 'printer',
  customMarginsIn: { ...DEFAULT_CUSTOM_PRINT_MARGINS_IN },
  customLinked: true,
  linkTopBottom: true,
  linkLeftRight: true,
  linkAll: true,
  respectPrintMargins: true,
  alwaysShowMargins: false,
};

export const PRINT_MARGIN_DEFAULT_STORAGE_KEY = 'hezpdf_default_print_margins';
export const PRINT_MARGIN_USE_AS_DEFAULT_STORAGE_KEY = 'hezpdf_print_margins_use_as_default';
export const PRINT_MARGIN_ACTIVE_PRINTER_STORAGE_KEY = 'hezpdf_last_active_printer_margin_info';

export function clampPrintMarginIn(value: unknown, fallback = DEFAULT_PRINTABLE_MARGIN_IN): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return Math.max(0, Math.min(2, Math.round(fallback * 1000) / 1000));
  }
  return Math.max(0, Math.min(2, Math.round(value * 1000) / 1000));
}

export function sanitizePrintMarginSides(
  raw: unknown,
  fallback: PrintMarginSidesIn = DEFAULT_CUSTOM_PRINT_MARGINS_IN
): PrintMarginSidesIn {
  if (!raw || typeof raw !== 'object') {
    return {
      top: clampPrintMarginIn(fallback.top, 0.25),
      right: clampPrintMarginIn(fallback.right, 0.25),
      bottom: clampPrintMarginIn(fallback.bottom, 0.25),
      left: clampPrintMarginIn(fallback.left, 0.25),
    };
  }
  const obj = raw as Partial<PrintMarginSidesIn>;
  return {
    top: clampPrintMarginIn(obj.top, fallback.top),
    right: clampPrintMarginIn(obj.right, fallback.right),
    bottom: clampPrintMarginIn(obj.bottom, fallback.bottom),
    left: clampPrintMarginIn(obj.left, fallback.left),
  };
}

export function normalizePrintMarginSidesIn(
  marginsOrScalar?: Partial<PrintMarginSidesIn> | number | null,
  fallbackScalarIn = DEFAULT_PRINTABLE_MARGIN_IN
): PrintMarginSidesIn {
  const uniformFallback = clampPrintMarginIn(fallbackScalarIn, DEFAULT_PRINTABLE_MARGIN_IN);
  if (typeof marginsOrScalar === 'number') {
    const val = clampPrintMarginIn(marginsOrScalar, uniformFallback);
    return { top: val, right: val, bottom: val, left: val };
  }
  if (marginsOrScalar && typeof marginsOrScalar === 'object') {
    return {
      top: clampPrintMarginIn(marginsOrScalar.top, uniformFallback),
      right: clampPrintMarginIn(marginsOrScalar.right, uniformFallback),
      bottom: clampPrintMarginIn(marginsOrScalar.bottom, uniformFallback),
      left: clampPrintMarginIn(marginsOrScalar.left, uniformFallback),
    };
  }
  return {
    top: uniformFallback,
    right: uniformFallback,
    bottom: uniformFallback,
    left: uniformFallback,
  };
}

export function normalizePrintMarginLinks(
  raw: Partial<PrintMarginLinkState> & { customLinked?: boolean },
  fallback: PrintMarginLinkState = {
    linkTopBottom: true,
    linkLeftRight: true,
    linkAll: true,
  }
): PrintMarginLinkState {
  const hasExplicit3Link =
    typeof raw.linkAll === 'boolean' ||
    typeof raw.linkTopBottom === 'boolean' ||
    typeof raw.linkLeftRight === 'boolean';

  let linkTopBottom: boolean;
  let linkLeftRight: boolean;
  let linkAll: boolean;

  if (!hasExplicit3Link && typeof raw.customLinked === 'boolean') {
    linkTopBottom = raw.customLinked;
    linkLeftRight = raw.customLinked;
    linkAll = raw.customLinked;
  } else {
    linkTopBottom =
      typeof raw.linkTopBottom === 'boolean' ? raw.linkTopBottom : fallback.linkTopBottom;
    linkLeftRight =
      typeof raw.linkLeftRight === 'boolean' ? raw.linkLeftRight : fallback.linkLeftRight;
    linkAll = typeof raw.linkAll === 'boolean' ? raw.linkAll : fallback.linkAll;
  }

  // Invariant: linkAll=true forces both pair links true; either pair link false forces linkAll false.
  if (linkAll) {
    if (raw.linkTopBottom === false || raw.linkLeftRight === false) {
      linkAll = false;
    } else {
      linkTopBottom = true;
      linkLeftRight = true;
    }
  }
  if (!linkTopBottom || !linkLeftRight) {
    linkAll = false;
  }

  return { linkTopBottom, linkLeftRight, linkAll };
}

export function applyPrintMarginValueWithLinks(
  margins: PrintMarginSidesIn,
  links: PrintMarginLinkState,
  side: PrintMarginEdge,
  value: number
): PrintMarginSidesIn {
  const clamped = clampPrintMarginIn(value, margins[side]);
  if (links.linkAll) {
    return { top: clamped, right: clamped, bottom: clamped, left: clamped };
  }
  if ((side === 'top' || side === 'bottom') && links.linkTopBottom) {
    return { ...margins, top: clamped, bottom: clamped };
  }
  if ((side === 'left' || side === 'right') && links.linkLeftRight) {
    return { ...margins, left: clamped, right: clamped };
  }
  return { ...margins, [side]: clamped };
}

export function togglePrintMarginLink(
  margins: PrintMarginSidesIn,
  links: PrintMarginLinkState,
  which: 'all' | 'topBottom' | 'leftRight',
  lastEdited?: {
    any?: PrintMarginEdge;
    tb?: 'top' | 'bottom';
    lr?: 'left' | 'right';
  }
): { links: PrintMarginLinkState; margins: PrintMarginSidesIn } {
  if (which === 'all') {
    if (links.linkAll) {
      // Turning linkAll OFF preserves linkTopBottom and linkLeftRight
      return {
        links: {
          linkTopBottom: links.linkTopBottom,
          linkLeftRight: links.linkLeftRight,
          linkAll: false,
        },
        margins,
      };
    }
    // Turning linkAll ON sets all 3 true and syncs all 4 margins to most recently edited (or top)
    const sourceKey = lastEdited?.any ?? 'top';
    const syncVal = clampPrintMarginIn(margins[sourceKey], margins.top);
    return {
      links: { linkTopBottom: true, linkLeftRight: true, linkAll: true },
      margins: { top: syncVal, right: syncVal, bottom: syncVal, left: syncVal },
    };
  }

  if (which === 'topBottom') {
    if (links.linkTopBottom) {
      return {
        links: {
          linkTopBottom: false,
          linkLeftRight: links.linkLeftRight,
          linkAll: false,
        },
        margins,
      };
    }
    const sourceKey = lastEdited?.tb ?? 'top';
    const syncVal = clampPrintMarginIn(margins[sourceKey], margins.top);
    return {
      links: {
        linkTopBottom: true,
        linkLeftRight: links.linkLeftRight,
        linkAll: false,
      },
      margins: { ...margins, top: syncVal, bottom: syncVal },
    };
  }

  // which === 'leftRight'
  if (links.linkLeftRight) {
    return {
      links: {
        linkTopBottom: links.linkTopBottom,
        linkLeftRight: false,
        linkAll: false,
      },
      margins,
    };
  }
  const sourceKey = lastEdited?.lr ?? 'left';
  const syncVal = clampPrintMarginIn(margins[sourceKey], margins.left);
  return {
    links: {
      linkTopBottom: links.linkTopBottom,
      linkLeftRight: true,
      linkAll: false,
    },
    margins: { ...margins, left: syncVal, right: syncVal },
  };
}

export function sanitizeDocumentPrintMarginSettings(
  raw: unknown,
  fallback: DocumentPrintMarginSettings = DEFAULT_DOCUMENT_PRINT_MARGIN_SETTINGS
): DocumentPrintMarginSettings {
  if (!raw || typeof raw !== 'object') {
    return cloneDocumentPrintMarginSettings(fallback);
  }
  const obj = raw as Partial<DocumentPrintMarginSettings>;
  const links = normalizePrintMarginLinks(obj, {
    linkTopBottom: fallback.linkTopBottom,
    linkLeftRight: fallback.linkLeftRight,
    linkAll: fallback.linkAll,
  });
  return {
    source: obj.source === 'custom' ? 'custom' : obj.source === 'printer' ? 'printer' : fallback.source,
    customMarginsIn: sanitizePrintMarginSides(obj.customMarginsIn, fallback.customMarginsIn),
    customLinked: links.linkAll,
    linkTopBottom: links.linkTopBottom,
    linkLeftRight: links.linkLeftRight,
    linkAll: links.linkAll,
    respectPrintMargins:
      typeof obj.respectPrintMargins === 'boolean'
        ? obj.respectPrintMargins
        : fallback.respectPrintMargins,
    alwaysShowMargins:
      typeof obj.alwaysShowMargins === 'boolean'
        ? obj.alwaysShowMargins
        : fallback.alwaysShowMargins,
  };
}

export function cloneDocumentPrintMarginSettings(
  settings: DocumentPrintMarginSettings
): DocumentPrintMarginSettings {
  const links = normalizePrintMarginLinks(settings);
  return {
    source: settings.source,
    customMarginsIn: { ...settings.customMarginsIn },
    customLinked: links.linkAll,
    linkTopBottom: links.linkTopBottom,
    linkLeftRight: links.linkLeftRight,
    linkAll: links.linkAll,
    respectPrintMargins: settings.respectPrintMargins,
    alwaysShowMargins: settings.alwaysShowMargins,
  };
}

export function loadDefaultPrintMarginSettings(): DocumentPrintMarginSettings {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return cloneDocumentPrintMarginSettings(DEFAULT_DOCUMENT_PRINT_MARGIN_SETTINGS);
    }
    const raw = window.localStorage.getItem(PRINT_MARGIN_DEFAULT_STORAGE_KEY);
    if (!raw) {
      return cloneDocumentPrintMarginSettings(DEFAULT_DOCUMENT_PRINT_MARGIN_SETTINGS);
    }
    return sanitizeDocumentPrintMarginSettings(
      JSON.parse(raw),
      DEFAULT_DOCUMENT_PRINT_MARGIN_SETTINGS
    );
  } catch {
    return cloneDocumentPrintMarginSettings(DEFAULT_DOCUMENT_PRINT_MARGIN_SETTINGS);
  }
}

export function saveDefaultPrintMarginSettings(settings: DocumentPrintMarginSettings): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const clean = sanitizeDocumentPrintMarginSettings(settings);
    window.localStorage.setItem(PRINT_MARGIN_DEFAULT_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore quota/storage errors
  }
}

export function loadUsePrintMarginsAsDefault(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return true;
    const raw = window.localStorage.getItem(PRINT_MARGIN_USE_AS_DEFAULT_STORAGE_KEY);
    if (raw === null) return true;
    return raw !== 'false';
  } catch {
    return true;
  }
}

export function saveUsePrintMarginsAsDefault(enabled: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(PRINT_MARGIN_USE_AS_DEFAULT_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
}

export function loadCachedPrinterMarginInfo(): ActivePrinterMarginInfo | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(PRINT_MARGIN_ACTIVE_PRINTER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActivePrinterMarginInfo;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      printerName: typeof parsed.printerName === 'string' ? parsed.printerName : null,
      hardwareMarginIn: parsed.hardwareMarginIn
        ? {
            top:
              typeof parsed.hardwareMarginIn.top === 'number'
                ? clampPrintMarginIn(parsed.hardwareMarginIn.top)
                : undefined,
            right:
              typeof parsed.hardwareMarginIn.right === 'number'
                ? clampPrintMarginIn(parsed.hardwareMarginIn.right)
                : undefined,
            bottom:
              typeof parsed.hardwareMarginIn.bottom === 'number'
                ? clampPrintMarginIn(parsed.hardwareMarginIn.bottom)
                : undefined,
            left:
              typeof parsed.hardwareMarginIn.left === 'number'
                ? clampPrintMarginIn(parsed.hardwareMarginIn.left)
                : undefined,
          }
        : null,
      printerMarginIn:
        typeof parsed.printerMarginIn === 'number' && Number.isFinite(parsed.printerMarginIn)
          ? clampPrintMarginIn(parsed.printerMarginIn)
          : null,
      userOverrodePrinterMargin: Boolean(parsed.userOverrodePrinterMargin),
    };
  } catch {
    return null;
  }
}

export function saveCachedPrinterMarginInfo(info: ActivePrinterMarginInfo): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(PRINT_MARGIN_ACTIVE_PRINTER_STORAGE_KEY, JSON.stringify(info));
  } catch {
    // Ignore storage errors
  }
}

export function resolvePrinterDetectedMarginsIn(
  printerInfo?: ActivePrinterMarginInfo | null
): PrintMarginSidesIn {
  const uniformFallback = clampPrintMarginIn(
    printerInfo?.printerMarginIn,
    DEFAULT_PRINTABLE_MARGIN_IN
  );

  const hw = printerInfo?.hardwareMarginIn;
  if (hw) {
    const hasAnyValid =
      (typeof hw.top === 'number' && Number.isFinite(hw.top) && hw.top >= 0) ||
      (typeof hw.right === 'number' && Number.isFinite(hw.right) && hw.right >= 0) ||
      (typeof hw.bottom === 'number' && Number.isFinite(hw.bottom) && hw.bottom >= 0) ||
      (typeof hw.left === 'number' && Number.isFinite(hw.left) && hw.left >= 0);
    if (hasAnyValid) {
      return {
        top: clampPrintMarginIn(hw.top, uniformFallback),
        right: clampPrintMarginIn(hw.right, uniformFallback),
        bottom: clampPrintMarginIn(hw.bottom, uniformFallback),
        left: clampPrintMarginIn(hw.left, uniformFallback),
      };
    }
  }

  return {
    top: uniformFallback,
    right: uniformFallback,
    bottom: uniformFallback,
    left: uniformFallback,
  };
}

export function resolveCustomMarginsForSwitch(
  settings: DocumentPrintMarginSettings
): PrintMarginSidesIn {
  const raw = settings?.customMarginsIn;
  const hasSavedCustom =
    Boolean(raw) &&
    typeof raw.top === 'number' &&
    Number.isFinite(raw.top) &&
    typeof raw.right === 'number' &&
    Number.isFinite(raw.right) &&
    typeof raw.bottom === 'number' &&
    Number.isFinite(raw.bottom) &&
    typeof raw.left === 'number' &&
    Number.isFinite(raw.left);
  if (hasSavedCustom) {
    return sanitizePrintMarginSides(raw);
  }
  return sanitizePrintMarginSides(loadDefaultPrintMarginSettings().customMarginsIn);
}

export function resolveEffectivePrintMarginsIn(
  settings: DocumentPrintMarginSettings,
  printerInfo?: ActivePrinterMarginInfo | null
): PrintMarginSidesIn {
  if (settings.source === 'custom') {
    return sanitizePrintMarginSides(settings.customMarginsIn);
  }
  return resolvePrinterDetectedMarginsIn(printerInfo);
}

export function resolveEffectivePrintMarginsPt(
  settings: DocumentPrintMarginSettings,
  printerInfo?: ActivePrinterMarginInfo | null
): PrintMarginSidesIn {
  const m = resolveEffectivePrintMarginsIn(settings, printerInfo);
  return {
    top: m.top * 72,
    right: m.right * 72,
    bottom: m.bottom * 72,
    left: m.left * 72,
  };
}

export function arePrintMarginSidesEqual(
  a: PrintMarginSidesIn,
  b: PrintMarginSidesIn
): boolean {
  return (
    Math.abs(a.top - b.top) < 0.0005 &&
    Math.abs(a.right - b.right) < 0.0005 &&
    Math.abs(a.bottom - b.bottom) < 0.0005 &&
    Math.abs(a.left - b.left) < 0.0005
  );
}

export function arePrintMarginsUniform(margins: PrintMarginSidesIn): boolean {
  return (
    Math.abs(margins.top - margins.right) < 0.0005 &&
    Math.abs(margins.top - margins.bottom) < 0.0005 &&
    Math.abs(margins.top - margins.left) < 0.0005
  );
}

export function formatPrintMarginIn(value: number): string {
  return clampPrintMarginIn(value, 0).toFixed(3);
}

export function formatPrintMarginsSummary(margins: PrintMarginSidesIn): string {
  if (arePrintMarginsUniform(margins)) {
    return `${formatPrintMarginIn(margins.top)}"`;
  }
  return `T ${formatPrintMarginIn(margins.top)}" · R ${formatPrintMarginIn(
    margins.right
  )}" · B ${formatPrintMarginIn(margins.bottom)}" · L ${formatPrintMarginIn(margins.left)}"`;
}
