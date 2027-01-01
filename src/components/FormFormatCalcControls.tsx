import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Lock,
  Search,
  SlidersHorizontal,
  XCircle,
} from 'lucide-react';
import type {
  FormCalculationRule,
  FormFieldConfig,
  FormFormatRule,
  FormRawAaScripts,
  FormValidationRule,
  PdfAnnotation,
} from '../types/pdf';
import {
  formatFormFieldValue,
  formatSimplifiedFieldNameToken,
  generateAcrobatAaScripts,
  isStandardAcrobatScript,
  validateSimplifiedFieldExpression,
} from '../utils/formFieldFormatters';
import { getFormFieldDisplayLabel } from '../utils/savedText';
import { isFormFieldType } from '../utils/styleCapabilities';
import { summarizeValues } from '../utils/mixedSelectionState';
import { MixedDiagonalToggleContent } from './MixedDiagonalToggleContent';

export interface FormFormatCalcControlsProps {
  /** Qualified /T name of the field currently being edited */
  fieldName?: string;
  /** Current FormFieldConfig for the field */
  formField?: FormFieldConfig;
  /** All selected form fields when editing multi-select format/validation in the ribbon */
  selectedFormFields?: PdfAnnotation[];
  /** All document annotations (for source field picker and /CO ordering) */
  allAnnotations: PdfAnnotation[];
  /** Current document /AcroForm /CO order */
  calculationOrder?: string[];
  /** Emits FormFieldConfig patch when format, validation, calculation, rawAaScripts, or readOnly changes */
  onChangeFormField: (patch: Partial<FormFieldConfig>) => void;
  /** Optional per-target patch builder for multi-select edits so sub-options & /AA scripts merge cleanly per field */
  onPatchFormFieldEach?: (
    buildPatch: (targetFormField: FormFieldConfig) => Partial<FormFieldConfig>
  ) => void;
  /** Emits updated /AcroForm /CO field name array when the user reorders calculated fields */
  onChangeCalculationOrder?: (nextOrder: string[]) => void;
  /** Which sections to render: 'format' (Format + Validation), 'calculate' (Calculation + /CO), or 'all' / 'both' */
  section?: 'all' | 'both' | 'format' | 'calculate';
  /** Compact density for ribbon popovers */
  compact?: boolean;
}

const SEP_STYLE_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: '1,234.56' },
  { value: 1, label: '1234.56' },
  { value: 2, label: '1.234,56' },
  { value: 3, label: '1234,56' },
];

const CURRENCY_PRESETS = ['', '$', '€', '£', '¥'] as const;

const DATE_PRESETS: Array<{ value: string; label: string }> = [
  { value: 'mm/dd/yyyy', label: 'mm/dd/yyyy' },
  { value: 'm/d/yyyy', label: 'm/d/yyyy' },
  { value: 'yyyy-mm-dd', label: 'yyyy-mm-dd' },
  { value: 'dd/mm/yyyy', label: 'dd/mm/yyyy' },
  { value: 'mmm d, yyyy', label: 'mmm d, yyyy' },
  { value: 'mmmm d, yyyy', label: 'mmmm d, yyyy' },
];

const SPECIAL_SUBTYPE_OPTIONS: Array<{
  value: 'zip' | 'zip4' | 'phone' | 'ssn';
  label: string;
  sample: string;
}> = [
  { value: 'zip', label: 'ZIP Code (12345)', sample: '12345' },
  { value: 'zip4', label: 'ZIP+4 (12345-6789)', sample: '123456789' },
  { value: 'phone', label: 'Phone ((555) 123-4567)', sample: '5551234567' },
  { value: 'ssn', label: 'SSN (123-45-6789)', sample: '123456789' },
];

const CALC_OP_OPTIONS: Array<{ value: '' | FormCalculationRule['op']; label: string }> = [
  { value: '', label: 'None' },
  { value: 'SUM', label: 'Sum (SUM)' },
  { value: 'AVG', label: 'Average (AVG)' },
  { value: 'PRD', label: 'Product (PRD)' },
  { value: 'MIN', label: 'Minimum (MIN)' },
  { value: 'MAX', label: 'Maximum (MAX)' },
  { value: 'EXPR', label: 'Simplified Formula (e.g. (A + B) / C)' },
];

/**
 * Compact badge label for the Ribbon's Format button.
 */
export function getFormatBadgeLabel(rule?: FormFormatRule): string | null {
  if (!rule || rule.kind === 'none') return null;
  if (rule.kind === 'number') {
    return rule.currency ? 'Currency' : 'Number';
  }
  if (rule.kind === 'percent') return '%';
  if (rule.kind === 'date') return 'Date';
  if (rule.kind === 'special') {
    switch (rule.subtype) {
      case 'zip':
        return 'ZIP';
      case 'zip4':
        return 'ZIP+4';
      case 'phone':
        return 'Phone';
      case 'ssn':
        return 'SSN';
    }
  }
  return null;
}

/**
 * Compact badge label for the Ribbon's Calculate button.
 */
export function getCalcBadgeLabel(rule?: FormCalculationRule): string | null {
  if (!rule) return null;
  if (rule.op === 'EXPR') {
    return rule.sourceFieldNames.length > 0
      ? `Formula (${rule.sourceFieldNames.length})`
      : 'Formula';
  }
  return `${rule.op} (${rule.sourceFieldNames.length})`;
}

function getTodayIsoString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Updates only the `/AA` script slot(s) corresponding to the edited rule,
 * preserving any untouched custom scripts in other slots verbatim.
 */
function buildUpdatedAaScripts(
  currentRaw: FormRawAaScripts | undefined,
  slot: 'format' | 'validation' | 'calculation',
  nextConfig: FormFieldConfig
): FormRawAaScripts | undefined {
  const next: FormRawAaScripts = { ...(currentRaw || {}) };
  const generated = generateAcrobatAaScripts({
    ...nextConfig,
    rawAaScripts: undefined,
  });

  if (slot === 'format') {
    if (generated.F) next.F = generated.F;
    else delete next.F;
    if (generated.K) next.K = generated.K;
    else delete next.K;

    const isNumericKind =
      nextConfig.formatRule?.kind === 'number' || nextConfig.formatRule?.kind === 'percent';
    if (!isNumericKind && !nextConfig.validationRule && next.V && isStandardAcrobatScript(next.V)) {
      delete next.V;
    }
  } else if (slot === 'validation') {
    if (generated.V) next.V = generated.V;
    else delete next.V;
  } else if (slot === 'calculation') {
    if (generated.C) next.C = generated.C;
    else delete next.C;
  }

  return next.F || next.K || next.V || next.C ? next : undefined;
}

function parseOptionalNumber(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : undefined;
}

export const FormFormatCalcControls: React.FC<FormFormatCalcControlsProps> = ({
  fieldName = '',
  formField,
  selectedFormFields,
  allAnnotations,
  calculationOrder,
  onChangeFormField,
  onPatchFormFieldEach,
  onChangeCalculationOrder,
  section = 'all',
  compact = false,
}) => {
  const showFormat = section === 'all' || section === 'both' || section === 'format';
  const showCalculate = section === 'all' || section === 'both' || section === 'calculate';

  const formatTargetConfigs: FormFieldConfig[] = useMemo(() => {
    if (selectedFormFields && selectedFormFields.length > 0) {
      return selectedFormFields.map((a) => a.formField || {});
    }
    return [formField || {}];
  }, [selectedFormFields, formField]);

  const formatKindLabels: Record<FormFormatRule['kind'], string> = {
    none: 'None',
    number: 'Number / Currency',
    percent: 'Percentage',
    date: 'Date',
    special: 'Special',
  };
  const formatKindSummary = summarizeValues(
    formatTargetConfigs,
    (cfg) => cfg.formatRule?.kind ?? 'none',
    { formatLabel: (k) => formatKindLabels[k] || k }
  );
  const isFormatKindMixed = formatKindSummary.isMixed;

  const formatRule: FormFormatRule = formField?.formatRule ?? { kind: 'none' };
  const validationRule = formField?.validationRule;
  const calculationRule = formField?.calculationRule;
  const rawAaScripts = formField?.rawAaScripts;
  const trimmedSelfName = fieldName.trim();

  // Sub-option mixed summaries when all selected fields share the same Format Category
  const numDecimalsSummary = summarizeValues(
    !isFormatKindMixed && (formatRule.kind === 'number' || formatRule.kind === 'percent')
      ? formatTargetConfigs
      : [],
    (cfg) => {
      const r = cfg.formatRule;
      const d = r && (r.kind === 'number' || r.kind === 'percent') ? r.decimals : 2;
      return Math.max(0, Math.min(4, d));
    },
    { formatLabel: (d) => `${d} decimal${d === 1 ? '' : 's'}`, sort: (a, b) => a - b }
  );
  const numSepSummary = summarizeValues(
    !isFormatKindMixed && (formatRule.kind === 'number' || formatRule.kind === 'percent')
      ? formatTargetConfigs
      : [],
    (cfg) => {
      const r = cfg.formatRule;
      const s = r && (r.kind === 'number' || r.kind === 'percent') ? r.sepStyle : 0;
      return Math.max(0, Math.min(3, s));
    },
    { formatLabel: (s) => SEP_STYLE_OPTIONS.find((o) => o.value === s)?.label || String(s) }
  );
  const numCurrencySummary = summarizeValues(
    !isFormatKindMixed && formatRule.kind === 'number' ? formatTargetConfigs : [],
    (cfg) => (cfg.formatRule?.kind === 'number' ? cfg.formatRule.currency : ''),
    { formatLabel: (c) => (c ? c : 'None') }
  );
  const numNegSummary = summarizeValues(
    !isFormatKindMixed && formatRule.kind === 'number' ? formatTargetConfigs : [],
    (cfg) => {
      const n = cfg.formatRule?.kind === 'number' ? cfg.formatRule.negStyle : 0;
      return n === 2 || n === 3 ? 2 : 0;
    },
    { formatLabel: (n) => (n === 2 ? '(123)' : '-123') }
  );
  const numPrependSummary = summarizeValues(
    !isFormatKindMixed && formatRule.kind === 'number' ? formatTargetConfigs : [],
    (cfg) => (cfg.formatRule?.kind === 'number' ? cfg.formatRule.currencyPrepend !== false : true),
    { formatLabel: (b) => (b ? 'Before' : 'After') }
  );
  const dateFormatSummary = summarizeValues(
    !isFormatKindMixed && formatRule.kind === 'date' ? formatTargetConfigs : [],
    (cfg) => (cfg.formatRule?.kind === 'date' ? cfg.formatRule.format : 'mm/dd/yyyy')
  );
  const specialSubtypeSummary = summarizeValues(
    !isFormatKindMixed && formatRule.kind === 'special' ? formatTargetConfigs : [],
    (cfg) => (cfg.formatRule?.kind === 'special' ? cfg.formatRule.subtype : 'zip'),
    {
      formatLabel: (s) =>
        SPECIAL_SUBTYPE_OPTIONS.find((o) => o.value === s)?.label || s.toUpperCase(),
    }
  );
  const minValSummary = summarizeValues(
    !isFormatKindMixed && (formatRule.kind === 'number' || formatRule.kind === 'percent')
      ? formatTargetConfigs
      : [],
    (cfg) => cfg.validationRule?.min,
    {
      normalizeKey: (v) => (v === undefined ? '__none__' : String(v)),
      formatLabel: (v) => (v === undefined ? 'None' : String(v)),
    }
  );
  const maxValSummary = summarizeValues(
    !isFormatKindMixed && (formatRule.kind === 'number' || formatRule.kind === 'percent')
      ? formatTargetConfigs
      : [],
    (cfg) => cfg.validationRule?.max,
    {
      normalizeKey: (v) => (v === undefined ? '__none__' : String(v)),
      formatLabel: (v) => (v === undefined ? 'None' : String(v)),
    }
  );
  const hasAnyRangeValidation = formatTargetConfigs.some(
    (cfg) => cfg.validationRule?.min !== undefined || cfg.validationRule?.max !== undefined
  );
  const hasAnySubOptionMixed =
    isFormatKindMixed ||
    numDecimalsSummary.isMixed ||
    numSepSummary.isMixed ||
    numCurrencySummary.isMixed ||
    numNegSummary.isMixed ||
    numPrependSummary.isMixed ||
    dateFormatSummary.isMixed ||
    specialSubtypeSummary.isMixed;

  // Detect custom (non-standard) PDF JS in the relevant /AA slots
  const hasCustomJs = useMemo(() => {
    const configs = formatTargetConfigs;
    return configs.some((cfg) => {
      const scripts = cfg.rawAaScripts;
      if (!scripts) return false;
      const scriptsToCheck: Array<string | undefined> = [];
      if (showFormat) {
        scriptsToCheck.push(scripts.F, scripts.K, scripts.V);
      }
      if (showCalculate) {
        scriptsToCheck.push(scripts.C);
      }
      return scriptsToCheck.some((s) => Boolean(s && s.trim()) && !isStandardAcrobatScript(s));
    });
  }, [formatTargetConfigs, showCalculate, showFormat]);

  // Custom currency selector UI state
  const currentCurrency =
    !numCurrencySummary.isMixed && formatRule.kind === 'number'
      ? numCurrencySummary.value ?? formatRule.currency
      : '';
  const isPresetCurrency = (CURRENCY_PRESETS as readonly string[]).includes(currentCurrency);
  const [customCurrencyMode, setCustomCurrencyMode] = useState(
    () => formatRule.kind === 'number' && !numCurrencySummary.isMixed && !isPresetCurrency
  );

  useEffect(() => {
    if (formatRule.kind === 'number' && !numCurrencySummary.isMixed && !isPresetCurrency) {
      setCustomCurrencyMode(true);
    } else if (numCurrencySummary.isMixed) {
      setCustomCurrencyMode(false);
    }
  }, [formatRule.kind, isPresetCurrency, numCurrencySummary.isMixed]);

  // Custom date pattern draft (Enter/blur with untouched blank-on-blur no-op guard)
  const [datePatternDraft, setDatePatternDraft] = useState<string>(() =>
    formatRule.kind === 'date' && !dateFormatSummary.isMixed ? formatRule.format : ''
  );
  const [datePatternFocused, setDatePatternFocused] = useState(false);
  const datePatternDirtyRef = useRef(false);
  useEffect(() => {
    if (!datePatternFocused) {
      setDatePatternDraft(
        formatRule.kind === 'date' && !dateFormatSummary.isMixed ? formatRule.format : ''
      );
    }
  }, [formatRule, dateFormatSummary.isMixed, datePatternFocused]);

  // Min/Max validation draft inputs (Enter/blur commit + untouched blank-on-blur no-op guard)
  const [minDraft, setMinDraft] = useState<string>(() =>
    !minValSummary.isMixed && minValSummary.value !== undefined ? String(minValSummary.value) : ''
  );
  const [minFocused, setMinFocused] = useState(false);
  const minDirtyRef = useRef(false);
  const [maxDraft, setMaxDraft] = useState<string>(() =>
    !maxValSummary.isMixed && maxValSummary.value !== undefined ? String(maxValSummary.value) : ''
  );
  const [maxFocused, setMaxFocused] = useState(false);
  const maxDirtyRef = useRef(false);

  useEffect(() => {
    if (!minFocused) {
      setMinDraft(
        !minValSummary.isMixed && minValSummary.value !== undefined
          ? String(minValSummary.value)
          : ''
      );
    }
  }, [minValSummary.isMixed, minValSummary.value, minFocused]);

  useEffect(() => {
    if (!maxFocused) {
      setMaxDraft(
        !maxValSummary.isMixed && maxValSummary.value !== undefined
          ? String(maxValSummary.value)
          : ''
      );
    }
  }, [maxValSummary.isMixed, maxValSummary.value, maxFocused]);

  // Source field search, simplified formula draft, & /CO disclosure state
  const [fieldSearch, setFieldSearch] = useState('');
  const [calcOrderExpanded, setCalcOrderExpanded] = useState(false);
  const exprInputRef = useRef<HTMLInputElement | null>(null);
  const externalExpr = calculationRule?.op === 'EXPR' ? calculationRule.expression : '';
  const [exprDraft, setExprDraft] = useState<string>(externalExpr);

  useEffect(() => {
    setExprDraft(externalExpr);
  }, [externalExpr, trimmedSelfName]);

  const exprValidation = useMemo(() => {
    if (!exprDraft.trim()) {
      return { valid: false, sourceFieldNames: [] as string[], error: undefined as string | undefined };
    }
    return validateSimplifiedFieldExpression(exprDraft);
  }, [exprDraft]);

  const applyPerTargetFormFieldPatch = (
    buildPatch: (targetFormField: FormFieldConfig) => Partial<FormFieldConfig>
  ) => {
    if (onPatchFormFieldEach) {
      onPatchFormFieldEach(buildPatch);
    } else {
      onChangeFormField(buildPatch(formField || {}));
    }
  };

  const commitFormatRule = (nextRule: FormFormatRule) => {
    const isNumericKind = nextRule.kind === 'number' || nextRule.kind === 'percent';
    applyPerTargetFormFieldPatch((targetFf) => {
      const nextValidation = isNumericKind ? targetFf.validationRule : undefined;
      const nextConfig: FormFieldConfig = {
        ...targetFf,
        formatRule: nextRule.kind === 'none' ? undefined : nextRule,
        validationRule: nextValidation,
      };
      const nextRawAa = buildUpdatedAaScripts(targetFf.rawAaScripts, 'format', {
        ...nextConfig,
        formatRule: nextRule,
      });
      return {
        formatRule: nextRule.kind === 'none' ? undefined : nextRule,
        ...(isNumericKind ? {} : { validationRule: undefined }),
        rawAaScripts: nextRawAa,
      };
    });
  };

  const commitFormatRulePatch = (partial: Record<string, unknown>) => {
    applyPerTargetFormFieldPatch((targetFf) => {
      const baseRule =
        targetFf.formatRule && targetFf.formatRule.kind === formatRule.kind
          ? targetFf.formatRule
          : formatRule;
      const mergedRule = {
        ...baseRule,
        ...partial,
      } as FormFormatRule;
      const isNumericKind = mergedRule.kind === 'number' || mergedRule.kind === 'percent';
      const nextValidation = isNumericKind ? targetFf.validationRule : undefined;
      const nextConfig: FormFieldConfig = {
        ...targetFf,
        formatRule: mergedRule.kind === 'none' ? undefined : mergedRule,
        validationRule: nextValidation,
      };
      const nextRawAa = buildUpdatedAaScripts(targetFf.rawAaScripts, 'format', {
        ...nextConfig,
        formatRule: mergedRule,
      });
      return {
        formatRule: mergedRule.kind === 'none' ? undefined : mergedRule,
        ...(isNumericKind ? {} : { validationRule: undefined }),
        rawAaScripts: nextRawAa,
      };
    });
  };

  const commitValidationPatch = (patch: {
    min?: number | undefined;
    max?: number | undefined;
    clearAll?: boolean;
  }) => {
    applyPerTargetFormFieldPatch((targetFf) => {
      const curVal = targetFf.validationRule;
      const nextMin = patch.clearAll ? undefined : 'min' in patch ? patch.min : curVal?.min;
      const nextMax = patch.clearAll ? undefined : 'max' in patch ? patch.max : curVal?.max;
      const nextVal: FormValidationRule | undefined =
        nextMin !== undefined || nextMax !== undefined
          ? {
              min: nextMin,
              max: nextMax,
              includeMin: curVal?.includeMin ?? true,
              includeMax: curVal?.includeMax ?? true,
            }
          : undefined;
      const nextConfig: FormFieldConfig = {
        ...targetFf,
        validationRule: nextVal,
      };
      const nextRawAa = buildUpdatedAaScripts(targetFf.rawAaScripts, 'validation', nextConfig);
      return {
        validationRule: nextVal,
        rawAaScripts: nextRawAa,
      };
    });
  };

  const commitCalculationRule = (nextRule: FormCalculationRule | undefined) => {
    const nextConfig: FormFieldConfig = {
      ...(formField || {}),
      calculationRule: nextRule,
    };
    const nextRawAa = buildUpdatedAaScripts(rawAaScripts, 'calculation', nextConfig);
    onChangeFormField({
      calculationRule: nextRule,
      rawAaScripts: nextRawAa,
    });
  };

  // Format live preview string (omitted when multi-selected fields have differing format rules)
  const formatPreview = useMemo(() => {
    if (hasAnySubOptionMixed) return null;
    if (formatRule.kind === 'none') return null;
    if (formatRule.kind === 'number') {
      const pos = formatFormFieldValue('1234.5', formatRule);
      const neg = formatFormFieldValue('-1234.5', formatRule);
      return `${pos}  /  ${neg}`;
    }
    if (formatRule.kind === 'percent') {
      return formatFormFieldValue('0.0825', formatRule);
    }
    if (formatRule.kind === 'date') {
      return formatFormFieldValue(getTodayIsoString(), formatRule);
    }
    if (formatRule.kind === 'special') {
      const entry = SPECIAL_SUBTYPE_OPTIONS.find((o) => o.value === formatRule.subtype);
      return formatFormFieldValue(entry?.sample || '12345', formatRule);
    }
    return null;
  }, [formatRule, hasAnySubOptionMixed]);

  // Unique named value-bearing form fields for source picker (excluding self)
  const availableSourceFields = useMemo(() => {
    const byName = new Map<string, { fieldName: string; displayLabel: string; type: string }>();
    for (const annot of allAnnotations) {
      if (!isFormFieldType(annot.type) || annot.type === 'form-button') continue;
      const name = (annot.fieldName || '').trim();
      if (!name || name === trimmedSelfName) continue;
      if (!byName.has(name)) {
        const displayLabel = getFormFieldDisplayLabel({
          tooltip: annot.formField?.tooltip,
          fieldName: name,
          mappingName: annot.formField?.mappingName,
        });
        byName.set(name, {
          fieldName: name,
          displayLabel: displayLabel || name,
          type: annot.type,
        });
      }
    }
    // Include any currently selected source field names not found in annotations (e.g. imported PDF)
    if (calculationRule) {
      for (const srcName of calculationRule.sourceFieldNames) {
        const clean = srcName.trim();
        if (clean && clean !== trimmedSelfName && !byName.has(clean)) {
          byName.set(clean, {
            fieldName: clean,
            displayLabel: clean,
            type: 'form-textfield',
          });
        }
      }
    }
    return Array.from(byName.values()).sort((a, b) =>
      a.displayLabel.localeCompare(b.displayLabel, undefined, { numeric: true, sensitivity: 'base' })
    );
  }, [allAnnotations, calculationRule, trimmedSelfName]);

  const filteredSourceFields = useMemo(() => {
    const q = fieldSearch.trim().toLowerCase();
    if (!q) return availableSourceFields;
    return availableSourceFields.filter(
      (f) =>
        f.displayLabel.toLowerCase().includes(q) || f.fieldName.toLowerCase().includes(q)
    );
  }, [availableSourceFields, fieldSearch]);

  // Ordered list of all calculated fields in the document for /CO reordering
  const orderedCalcFields = useMemo(() => {
    const calcFieldMeta = new Map<
      string,
      { fieldName: string; displayLabel: string; op: FormCalculationRule['op'] }
    >();
    for (const annot of allAnnotations) {
      if (!isFormFieldType(annot.type)) continue;
      const name = (annot.fieldName || '').trim();
      if (!name) continue;
      // Reflect live draft calculationRule for the currently edited field
      const effectiveRule =
        name === trimmedSelfName ? calculationRule : annot.formField?.calculationRule;
      const hasActiveCalc =
        effectiveRule &&
        (effectiveRule.op === 'EXPR'
          ? effectiveRule.expression.trim().length > 0
          : effectiveRule.sourceFieldNames.length > 0);
      if (hasActiveCalc && effectiveRule) {
        if (!calcFieldMeta.has(name)) {
          const displayLabel = getFormFieldDisplayLabel({
            tooltip: annot.formField?.tooltip,
            fieldName: name,
            mappingName: annot.formField?.mappingName,
          });
          calcFieldMeta.set(name, {
            fieldName: name,
            displayLabel: displayLabel || name,
            op: effectiveRule.op,
          });
        }
      }
    }
    // Also ensure the current field is included if it has a draft calculationRule
    const currentHasActiveCalc =
      calculationRule &&
      (calculationRule.op === 'EXPR'
        ? calculationRule.expression.trim().length > 0
        : calculationRule.sourceFieldNames.length > 0);
    if (
      trimmedSelfName &&
      currentHasActiveCalc &&
      calculationRule &&
      !calcFieldMeta.has(trimmedSelfName)
    ) {
      const displayLabel = getFormFieldDisplayLabel({
        tooltip: formField?.tooltip,
        fieldName: trimmedSelfName,
        mappingName: formField?.mappingName,
      });
      calcFieldMeta.set(trimmedSelfName, {
        fieldName: trimmedSelfName,
        displayLabel: displayLabel || trimmedSelfName,
        op: calculationRule.op,
      });
    }

    const ordered: Array<{ fieldName: string; displayLabel: string; op: FormCalculationRule['op'] }> =
      [];
    const seen = new Set<string>();
    if (Array.isArray(calculationOrder)) {
      for (const rawName of calculationOrder) {
        const clean = rawName.trim();
        const meta = calcFieldMeta.get(clean);
        if (meta && !seen.has(clean)) {
          seen.add(clean);
          ordered.push(meta);
        }
      }
    }
    for (const [name, meta] of calcFieldMeta.entries()) {
      if (!seen.has(name)) {
        seen.add(name);
        ordered.push(meta);
      }
    }
    return ordered;
  }, [
    allAnnotations,
    calculationOrder,
    calculationRule,
    formField?.mappingName,
    formField?.tooltip,
    trimmedSelfName,
  ]);

  const handleMoveCalcOrder = (index: number, delta: -1 | 1) => {
    if (!onChangeCalculationOrder) return;
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= orderedCalcFields.length) return;
    const nextNames = orderedCalcFields.map((f) => f.fieldName);
    const [moved] = nextNames.splice(index, 1);
    nextNames.splice(targetIdx, 0, moved);
    onChangeCalculationOrder(nextNames);
  };

  const handleToggleSourceField = (srcName: string) => {
    if (!calculationRule || calculationRule.op === 'EXPR') return;
    const exists = calculationRule.sourceFieldNames.includes(srcName);
    const nextSources = exists
      ? calculationRule.sourceFieldNames.filter((n) => n !== srcName)
      : [...calculationRule.sourceFieldNames, srcName];
    commitCalculationRule({
      ...calculationRule,
      sourceFieldNames: nextSources,
    });
  };

  const handleExprChange = (nextExpr: string) => {
    setExprDraft(nextExpr);
    const res = validateSimplifiedFieldExpression(nextExpr);
    if (res.valid) {
      commitCalculationRule({
        op: 'EXPR',
        expression: nextExpr.trim(),
        sourceFieldNames: res.sourceFieldNames,
      });
    } else if (!nextExpr.trim()) {
      commitCalculationRule({
        op: 'EXPR',
        expression: '',
        sourceFieldNames: [],
      });
    }
  };

  const handleInsertFormulaToken = (tokenText: string) => {
    const input = exprInputRef.current;
    const current = exprDraft;
    const start = input?.selectionStart ?? current.length;
    const end = input?.selectionEnd ?? current.length;
    const before = current.slice(0, start);
    const after = current.slice(end);
    const needLeadingSpace = before.length > 0 && !/[\s(+\-*/]$/.test(before);
    const needTrailingSpace = after.length > 0 && !/^[\s)+\-*/]/.test(after);
    const inserted = `${needLeadingSpace ? ' ' : ''}${tokenText}${needTrailingSpace ? ' ' : ''}`;
    const nextVal = `${before}${inserted}${after}`;
    handleExprChange(nextVal);
    const nextCaret = before.length + inserted.length;
    requestAnimationFrame(() => {
      if (exprInputRef.current) {
        exprInputRef.current.focus();
        exprInputRef.current.setSelectionRange(nextCaret, nextCaret);
      }
    });
  };

  const selectedSourceSet = useMemo(
    () => new Set(calculationRule?.sourceFieldNames || []),
    [calculationRule]
  );

  const isDatePreset =
    formatRule.kind === 'date' && DATE_PRESETS.some((p) => p.value === formatRule.format);

  return (
    <div className={compact ? 'space-y-2.5 text-xs text-slate-800' : 'space-y-3.5 text-xs text-slate-800'}>
      {/* Custom JS Safety Notice */}
      {hasCustomJs && (
        <div className="flex items-start gap-2 px-2.5 py-2 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-[11px] leading-snug">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
          <span>
            This field has custom PDF JavaScript (preserved on save). Applying a rule below will
            replace the corresponding <code className="font-mono text-[10px]">/AA</code> script.
          </span>
        </div>
      )}

      {/* FORMAT & RANGE VALIDATION SECTION */}
      {showFormat && (
        <div
          className={
            compact
              ? 'space-y-2.5'
              : 'p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-2.5'
          }
        >
          {!compact && (
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
                <SlidersHorizontal className="w-3.5 h-3.5 text-blue-600" />
                <span>Format &amp; Validation</span>
              </div>
              {formatPreview && (
                <span
                  title="Live formatted preview"
                  className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-[10px] font-mono font-semibold text-blue-800"
                >
                  {formatPreview}
                </span>
              )}
            </div>
          )}

          {/* Category selector + compact live preview chip */}
          <div className="flex items-end gap-2">
            <label
              title={
                isFormatKindMixed
                  ? `Mixed format categories: ${formatKindSummary.tooltipList}`
                  : 'Format Category'
              }
              className="flex-1 min-w-0 space-y-1"
            >
              <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                Format Category
              </span>
              <select
                value={isFormatKindMixed ? '__mixed__' : formatRule.kind}
                onChange={(e) => {
                  if (e.target.value === '__mixed__') return;
                  const kind = e.target.value as FormFormatRule['kind'];
                  if (kind === 'none') {
                    commitFormatRule({ kind: 'none' });
                  } else if (kind === 'number') {
                    setCustomCurrencyMode(false);
                    commitFormatRule({
                      kind: 'number',
                      decimals: 2,
                      sepStyle: 0,
                      negStyle: 0,
                      currency: '',
                      currencyPrepend: true,
                    });
                  } else if (kind === 'percent') {
                    commitFormatRule({
                      kind: 'percent',
                      decimals: 2,
                      sepStyle: 0,
                    });
                  } else if (kind === 'date') {
                    commitFormatRule({
                      kind: 'date',
                      format: 'mm/dd/yyyy',
                    });
                  } else if (kind === 'special') {
                    commitFormatRule({
                      kind: 'special',
                      subtype: 'zip',
                    });
                  }
                }}
                className={`w-full h-[28px] px-2 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 ${
                  isFormatKindMixed ? 'text-slate-500 italic' : 'text-slate-800'
                }`}
              >
                {isFormatKindMixed && (
                  <option value="__mixed__" disabled>
                    Mixed
                  </option>
                )}
                <option value="none">None</option>
                <option value="number">Number / Currency</option>
                <option value="percent">Percentage</option>
                <option value="date">Date</option>
                <option value="special">Special (ZIP, Phone, SSN)</option>
              </select>
            </label>

            {compact && formatPreview && (
              <div className="shrink-0 flex flex-col items-end gap-0.5">
                <span className="text-[9px] font-semibold uppercase tracking-wide text-slate-400">
                  Preview
                </span>
                <span
                  title="Live formatted preview"
                  className="px-2 py-1 rounded bg-blue-50 border border-blue-200 text-[10px] font-mono font-semibold text-blue-800 max-w-[155px] truncate"
                >
                  {formatPreview}
                </span>
              </div>
            )}
          </div>

          {isFormatKindMixed && (
            <div className="px-2 py-1.5 rounded bg-slate-50 border border-slate-200 text-[10.5px] text-slate-500 leading-snug">
              Selected fields use different formats — pick a format above to unify them.
            </div>
          )}

          {/* Number / Currency Options */}
          {!isFormatKindMixed && formatRule.kind === 'number' && (
            <div className="space-y-2 pt-0.5">
              <div className="grid grid-cols-2 gap-2">
                <label
                  title={
                    numDecimalsSummary.isMixed
                      ? `Mixed decimal places: ${numDecimalsSummary.tooltipList}`
                      : 'Decimal places'
                  }
                  className="space-y-1"
                >
                  <span className="text-[10px] font-medium text-slate-600">Decimals</span>
                  <select
                    value={
                      numDecimalsSummary.isMixed
                        ? '__mixed__'
                        : Math.max(0, Math.min(4, formatRule.decimals))
                    }
                    onChange={(e) => {
                      if (e.target.value === '__mixed__') return;
                      commitFormatRulePatch({ decimals: Number(e.target.value) });
                    }}
                    className={`w-full h-[26px] px-1.5 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 ${
                      numDecimalsSummary.isMixed ? 'text-slate-500 italic' : 'text-slate-800'
                    }`}
                  >
                    {numDecimalsSummary.isMixed && (
                      <option value="__mixed__" disabled>
                        Mixed
                      </option>
                    )}
                    {[0, 1, 2, 3, 4].map((d) => (
                      <option key={d} value={d}>
                        {d} decimal{d === 1 ? '' : 's'}
                      </option>
                    ))}
                  </select>
                </label>

                <label
                  title={
                    numSepSummary.isMixed
                      ? `Mixed separator styles: ${numSepSummary.tooltipList}`
                      : 'Separator Style'
                  }
                  className="space-y-1"
                >
                  <span className="text-[10px] font-medium text-slate-600">Separator Style</span>
                  <select
                    value={
                      numSepSummary.isMixed
                        ? '__mixed__'
                        : Math.max(0, Math.min(3, formatRule.sepStyle))
                    }
                    onChange={(e) => {
                      if (e.target.value === '__mixed__') return;
                      commitFormatRulePatch({ sepStyle: Number(e.target.value) });
                    }}
                    className={`w-full h-[26px] px-1.5 text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 ${
                      numSepSummary.isMixed ? 'text-slate-500 italic' : 'text-slate-800'
                    }`}
                  >
                    {numSepSummary.isMixed && (
                      <option value="__mixed__" disabled>
                        Mixed
                      </option>
                    )}
                    {SEP_STYLE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label
                  title={
                    numCurrencySummary.isMixed
                      ? `Mixed currency symbols: ${numCurrencySummary.tooltipList}`
                      : 'Currency Symbol'
                  }
                  className="space-y-1"
                >
                  <span className="text-[10px] font-medium text-slate-600">Currency Symbol</span>
                  <select
                    value={
                      numCurrencySummary.isMixed
                        ? '__mixed__'
                        : customCurrencyMode
                        ? '__custom__'
                        : currentCurrency
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '__mixed__') return;
                      if (val === '__custom__') {
                        setCustomCurrencyMode(true);
                        if (!formatRule.currency) {
                          commitFormatRulePatch({ currency: '$' });
                        }
                      } else {
                        setCustomCurrencyMode(false);
                        commitFormatRulePatch({ currency: val });
                      }
                    }}
                    className={`w-full h-[26px] px-1.5 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 ${
                      numCurrencySummary.isMixed ? 'text-slate-500 italic' : 'text-slate-800'
                    }`}
                  >
                    {numCurrencySummary.isMixed && (
                      <option value="__mixed__" disabled>
                        Mixed
                      </option>
                    )}
                    <option value="">None</option>
                    <option value="$">$ (USD)</option>
                    <option value="€">€ (EUR)</option>
                    <option value="£">£ (GBP)</option>
                    <option value="¥">¥ (JPY)</option>
                    <option value="__custom__">Custom...</option>
                  </select>
                </label>

                <label
                  title={
                    numNegSummary.isMixed
                      ? `Mixed negative styles: ${numNegSummary.tooltipList}`
                      : 'Negative Style'
                  }
                  className="space-y-1"
                >
                  <span className="text-[10px] font-medium text-slate-600">Negative Style</span>
                  <select
                    value={
                      numNegSummary.isMixed
                        ? '__mixed__'
                        : formatRule.negStyle === 2 || formatRule.negStyle === 3
                        ? 2
                        : 0
                    }
                    onChange={(e) => {
                      if (e.target.value === '__mixed__') return;
                      commitFormatRulePatch({ negStyle: Number(e.target.value) });
                    }}
                    className={`w-full h-[26px] px-1.5 text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 ${
                      numNegSummary.isMixed ? 'text-slate-500 italic' : 'text-slate-800'
                    }`}
                  >
                    {numNegSummary.isMixed && (
                      <option value="__mixed__" disabled>
                        Mixed
                      </option>
                    )}
                    <option value={0}>-123</option>
                    <option value={2}>(123)</option>
                  </select>
                </label>
              </div>

              {!numCurrencySummary.isMixed && (customCurrencyMode || formatRule.currency) && (
                <div className="grid grid-cols-2 gap-2">
                  {customCurrencyMode ? (
                    <label className="space-y-1">
                      <span className="text-[10px] font-medium text-slate-600">Custom Symbol</span>
                      <input
                        type="text"
                        maxLength={8}
                        value={formatRule.currency}
                        onChange={(e) =>
                          commitFormatRulePatch({ currency: e.target.value })
                        }
                        placeholder="e.g. CHF "
                        className="w-full h-[26px] px-2 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                      />
                    </label>
                  ) : (
                    <div />
                  )}
                  <div
                    title={
                      numPrependSummary.isMixed
                        ? `Mixed symbol positions: ${numPrependSummary.tooltipList}`
                        : 'Symbol Position'
                    }
                    className="space-y-1"
                  >
                    <span className="block text-[10px] font-medium text-slate-600">
                      Symbol Position
                    </span>
                    <div className="grid grid-cols-2 rounded border border-slate-300 overflow-hidden bg-white">
                      <button
                        type="button"
                        aria-pressed={
                          numPrependSummary.isMixed ? 'mixed' : formatRule.currencyPrepend
                        }
                        onClick={() => commitFormatRulePatch({ currencyPrepend: true })}
                        className={`relative overflow-hidden h-[24px] text-[11px] font-medium transition-colors ${
                          numPrependSummary.isMixed
                            ? 'ribbon-mixed-toggle'
                            : formatRule.currencyPrepend
                            ? 'bg-blue-600 text-white'
                            : 'text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <MixedDiagonalToggleContent
                          mixed={numPrependSummary.isMixed}
                          className="flex items-center justify-center"
                        >
                          Before
                        </MixedDiagonalToggleContent>
                      </button>
                      <button
                        type="button"
                        aria-pressed={
                          numPrependSummary.isMixed ? 'mixed' : !formatRule.currencyPrepend
                        }
                        onClick={() => commitFormatRulePatch({ currencyPrepend: false })}
                        className={`relative overflow-hidden h-[24px] text-[11px] font-medium transition-colors border-l border-slate-300 ${
                          numPrependSummary.isMixed
                            ? 'ribbon-mixed-toggle'
                            : !formatRule.currencyPrepend
                            ? 'bg-blue-600 text-white'
                            : 'text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <MixedDiagonalToggleContent
                          mixed={numPrependSummary.isMixed}
                          className="flex items-center justify-center"
                        >
                          After
                        </MixedDiagonalToggleContent>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Percentage Options */}
          {!isFormatKindMixed && formatRule.kind === 'percent' && (
            <div className="grid grid-cols-2 gap-2 pt-0.5">
              <label
                title={
                  numDecimalsSummary.isMixed
                    ? `Mixed decimal places: ${numDecimalsSummary.tooltipList}`
                    : 'Decimal places'
                }
                className="space-y-1"
              >
                <span className="text-[10px] font-medium text-slate-600">Decimals</span>
                <select
                  value={
                    numDecimalsSummary.isMixed
                      ? '__mixed__'
                      : Math.max(0, Math.min(4, formatRule.decimals))
                  }
                  onChange={(e) => {
                    if (e.target.value === '__mixed__') return;
                    commitFormatRulePatch({ decimals: Number(e.target.value) });
                  }}
                  className={`w-full h-[26px] px-1.5 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 ${
                    numDecimalsSummary.isMixed ? 'text-slate-500 italic' : 'text-slate-800'
                  }`}
                >
                  {numDecimalsSummary.isMixed && (
                    <option value="__mixed__" disabled>
                      Mixed
                    </option>
                  )}
                  {[0, 1, 2, 3, 4].map((d) => (
                    <option key={d} value={d}>
                      {d} decimal{d === 1 ? '' : 's'}
                    </option>
                  ))}
                </select>
              </label>

              <label
                title={
                  numSepSummary.isMixed
                    ? `Mixed separator styles: ${numSepSummary.tooltipList}`
                    : 'Separator Style'
                }
                className="space-y-1"
              >
                <span className="text-[10px] font-medium text-slate-600">Separator Style</span>
                <select
                  value={
                    numSepSummary.isMixed
                      ? '__mixed__'
                      : Math.max(0, Math.min(3, formatRule.sepStyle))
                  }
                  onChange={(e) => {
                    if (e.target.value === '__mixed__') return;
                    commitFormatRulePatch({ sepStyle: Number(e.target.value) });
                  }}
                  className={`w-full h-[26px] px-1.5 text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 ${
                    numSepSummary.isMixed ? 'text-slate-500 italic' : 'text-slate-800'
                  }`}
                >
                  {numSepSummary.isMixed && (
                    <option value="__mixed__" disabled>
                      Mixed
                    </option>
                  )}
                  {SEP_STYLE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          {/* Date Options */}
          {!isFormatKindMixed && formatRule.kind === 'date' && (
            <div className="space-y-2 pt-0.5">
              <label
                title={
                  dateFormatSummary.isMixed
                    ? `Mixed date formats: ${dateFormatSummary.tooltipList}`
                    : 'Date Format Preset'
                }
                className="block space-y-1"
              >
                <span className="text-[10px] font-medium text-slate-600">Date Format Preset</span>
                <select
                  value={
                    dateFormatSummary.isMixed
                      ? '__mixed__'
                      : isDatePreset
                      ? formatRule.format
                      : '__custom__'
                  }
                  onChange={(e) => {
                    if (e.target.value !== '__custom__' && e.target.value !== '__mixed__') {
                      commitFormatRule({ kind: 'date', format: e.target.value });
                    }
                  }}
                  className={`w-full h-[26px] px-1.5 text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 ${
                    dateFormatSummary.isMixed ? 'text-slate-500 italic' : 'text-slate-800'
                  }`}
                >
                  {dateFormatSummary.isMixed && (
                    <option value="__mixed__" disabled>
                      Mixed
                    </option>
                  )}
                  {DATE_PRESETS.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                  {!dateFormatSummary.isMixed && !isDatePreset && (
                    <option value="__custom__">Custom ({formatRule.format})</option>
                  )}
                </select>
              </label>

              <label
                title={
                  dateFormatSummary.isMixed
                    ? `Mixed date patterns: ${dateFormatSummary.tooltipList}`
                    : 'Custom Date Pattern'
                }
                className="block space-y-1"
              >
                <span className="text-[10px] font-medium text-slate-600">
                  Custom Date Pattern
                </span>
                <input
                  type="text"
                  value={
                    datePatternFocused
                      ? datePatternDraft
                      : dateFormatSummary.isMixed
                      ? ''
                      : formatRule.format
                  }
                  onFocus={() => {
                    datePatternDirtyRef.current = false;
                    setDatePatternDraft(dateFormatSummary.isMixed ? '' : formatRule.format);
                    setDatePatternFocused(true);
                  }}
                  onChange={(e) => {
                    datePatternDirtyRef.current = true;
                    setDatePatternDraft(e.target.value);
                  }}
                  onBlur={() => {
                    setDatePatternFocused(false);
                    if (!datePatternDirtyRef.current) return;
                    const trimmed = datePatternDraft.trim();
                    if (!trimmed) {
                      setDatePatternDraft(dateFormatSummary.isMixed ? '' : formatRule.format);
                      return;
                    }
                    commitFormatRule({ kind: 'date', format: trimmed });
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      (e.currentTarget as HTMLInputElement).blur();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      datePatternDirtyRef.current = false;
                      setDatePatternDraft(dateFormatSummary.isMixed ? '' : formatRule.format);
                      (e.currentTarget as HTMLInputElement).blur();
                    }
                  }}
                  placeholder={dateFormatSummary.isMixed ? '—' : 'e.g. mm/dd/yyyy'}
                  className="w-full h-[26px] px-2 text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 placeholder:text-slate-400"
                />
              </label>
            </div>
          )}

          {/* Special Format Options */}
          {!isFormatKindMixed && formatRule.kind === 'special' && (
            <label
              title={
                specialSubtypeSummary.isMixed
                  ? `Mixed special formats: ${specialSubtypeSummary.tooltipList}`
                  : 'Special Mask'
              }
              className="block space-y-1 pt-0.5"
            >
              <span className="text-[10px] font-medium text-slate-600">Special Mask</span>
              <select
                value={specialSubtypeSummary.isMixed ? '__mixed__' : formatRule.subtype}
                onChange={(e) => {
                  if (e.target.value === '__mixed__') return;
                  commitFormatRule({
                    kind: 'special',
                    subtype: e.target.value as 'zip' | 'zip4' | 'phone' | 'ssn',
                  });
                }}
                className={`w-full h-[26px] px-1.5 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 ${
                  specialSubtypeSummary.isMixed ? 'text-slate-500 italic' : 'text-slate-800'
                }`}
              >
                {specialSubtypeSummary.isMixed && (
                  <option value="__mixed__" disabled>
                    Mixed
                  </option>
                )}
                {SPECIAL_SUBTYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          {/* Range Validation Section (Number & Percentage only) */}
          {!isFormatKindMixed && (formatRule.kind === 'number' || formatRule.kind === 'percent') && (
            <div className="pt-2 border-t border-slate-200/80 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  Range Validation (Optional)
                </span>
                {hasAnyRangeValidation && (
                  <button
                    type="button"
                    onClick={() => {
                      minDirtyRef.current = false;
                      maxDirtyRef.current = false;
                      setMinDraft('');
                      setMaxDraft('');
                      commitValidationPatch({ clearAll: true });
                    }}
                    className="text-[10px] font-medium text-blue-600 hover:underline"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label
                  title={
                    minValSummary.isMixed
                      ? `Mixed minimum values: ${minValSummary.tooltipList}`
                      : 'Minimum allowed value'
                  }
                  className="space-y-0.5"
                >
                  <span className="text-[10px] font-medium text-slate-600">Min</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={
                      minFocused
                        ? minDraft
                        : minValSummary.isMixed
                        ? ''
                        : minValSummary.value !== undefined
                        ? String(minValSummary.value)
                        : ''
                    }
                    placeholder={minValSummary.isMixed ? '—' : 'No min'}
                    onFocus={() => {
                      minDirtyRef.current = false;
                      setMinDraft(
                        !minValSummary.isMixed && minValSummary.value !== undefined
                          ? String(minValSummary.value)
                          : ''
                      );
                      setMinFocused(true);
                    }}
                    onChange={(e) => {
                      minDirtyRef.current = true;
                      setMinDraft(e.target.value);
                    }}
                    onBlur={() => {
                      setMinFocused(false);
                      if (!minDirtyRef.current) return;
                      const trimmed = minDraft.trim();
                      if (trimmed === '') {
                        if (!minValSummary.isMixed) {
                          commitValidationPatch({ min: undefined });
                        }
                        return;
                      }
                      const parsed = parseOptionalNumber(trimmed);
                      if (parsed !== undefined) {
                        commitValidationPatch({ min: parsed });
                      } else {
                        setMinDraft(
                          !minValSummary.isMixed && minValSummary.value !== undefined
                            ? String(minValSummary.value)
                            : ''
                        );
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        (e.currentTarget as HTMLInputElement).blur();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        minDirtyRef.current = false;
                        setMinDraft(
                          !minValSummary.isMixed && minValSummary.value !== undefined
                            ? String(minValSummary.value)
                            : ''
                        );
                        (e.currentTarget as HTMLInputElement).blur();
                      }
                    }}
                    className="w-full h-[26px] px-2 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 placeholder:text-slate-400"
                  />
                </label>

                <label
                  title={
                    maxValSummary.isMixed
                      ? `Mixed maximum values: ${maxValSummary.tooltipList}`
                      : 'Maximum allowed value'
                  }
                  className="space-y-0.5"
                >
                  <span className="text-[10px] font-medium text-slate-600">Max</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={
                      maxFocused
                        ? maxDraft
                        : maxValSummary.isMixed
                        ? ''
                        : maxValSummary.value !== undefined
                        ? String(maxValSummary.value)
                        : ''
                    }
                    placeholder={maxValSummary.isMixed ? '—' : 'No max'}
                    onFocus={() => {
                      maxDirtyRef.current = false;
                      setMaxDraft(
                        !maxValSummary.isMixed && maxValSummary.value !== undefined
                          ? String(maxValSummary.value)
                          : ''
                      );
                      setMaxFocused(true);
                    }}
                    onChange={(e) => {
                      maxDirtyRef.current = true;
                      setMaxDraft(e.target.value);
                    }}
                    onBlur={() => {
                      setMaxFocused(false);
                      if (!maxDirtyRef.current) return;
                      const trimmed = maxDraft.trim();
                      if (trimmed === '') {
                        if (!maxValSummary.isMixed) {
                          commitValidationPatch({ max: undefined });
                        }
                        return;
                      }
                      const parsed = parseOptionalNumber(trimmed);
                      if (parsed !== undefined) {
                        commitValidationPatch({ max: parsed });
                      } else {
                        setMaxDraft(
                          !maxValSummary.isMixed && maxValSummary.value !== undefined
                            ? String(maxValSummary.value)
                            : ''
                        );
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        (e.currentTarget as HTMLInputElement).blur();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        maxDirtyRef.current = false;
                        setMaxDraft(
                          !maxValSummary.isMixed && maxValSummary.value !== undefined
                            ? String(maxValSummary.value)
                            : ''
                        );
                        (e.currentTarget as HTMLInputElement).blur();
                      }
                    }}
                    className="w-full h-[26px] px-2 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500 placeholder:text-slate-400"
                  />
                </label>
              </div>
            </div>
          )}
        </div>
      )}

      {/* CALCULATION & /CO ORDER SECTION */}
      {showCalculate && (
        <div
          className={
            compact
              ? 'space-y-2.5'
              : 'p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-2.5'
          }
        >
          {!compact && (
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
                <Calculator className="w-3.5 h-3.5 text-blue-600" />
                <span>Auto-Calculation</span>
              </div>
              {calculationRule && (
                <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-mono font-semibold text-emerald-800">
                  {getCalcBadgeLabel(calculationRule)}
                </span>
              )}
            </div>
          )}

          {/* Operation selector */}
          <label className="block space-y-1">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Calculation Operation
            </span>
            <select
              value={calculationRule?.op || ''}
              onChange={(e) => {
                const op = e.target.value as '' | FormCalculationRule['op'];
                if (!op) {
                  setExprDraft('');
                  commitCalculationRule(undefined);
                } else if (op === 'EXPR') {
                  const seedExpr =
                    calculationRule?.op === 'EXPR'
                      ? calculationRule.expression
                      : calculationRule && calculationRule.sourceFieldNames.length > 0
                      ? calculationRule.sourceFieldNames
                          .map((n) => formatSimplifiedFieldNameToken(n))
                          .join(' + ')
                      : '';
                  setExprDraft(seedExpr);
                  const res = seedExpr ? validateSimplifiedFieldExpression(seedExpr) : null;
                  commitCalculationRule({
                    op: 'EXPR',
                    expression: seedExpr,
                    sourceFieldNames: res?.valid ? res.sourceFieldNames : [],
                  });
                } else {
                  commitCalculationRule({
                    op,
                    sourceFieldNames: calculationRule?.sourceFieldNames || [],
                  });
                }
              }}
              className="w-full h-[28px] px-2 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
            >
              {CALC_OP_OPTIONS.map((opt) => (
                <option key={opt.value || 'none'} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          {/* Simplified Formula Builder OR Source Field Picker + Read-Only opt-in hint */}
          {calculationRule && (
            <>
              {calculationRule.op === 'EXPR' ? (
                <div className="space-y-2">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                        Simplified Formula
                      </span>
                      <div className="flex items-center gap-0.5">
                        {(['+', '-', '*', '/', '(', ')'] as const).map((opSym) => (
                          <button
                            key={opSym}
                            type="button"
                            onClick={() => handleInsertFormulaToken(opSym)}
                            title={`Insert "${opSym}"`}
                            className="w-5 h-5 rounded border border-slate-200 bg-white hover:bg-blue-50 hover:border-blue-300 text-[11px] font-mono font-semibold text-slate-700 flex items-center justify-center"
                          >
                            {opSym}
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      ref={exprInputRef}
                      type="text"
                      value={exprDraft}
                      onChange={(e) => handleExprChange(e.target.value)}
                      placeholder="e.g. (Subtotal + Tax) / Quantity"
                      className={`w-full h-[28px] px-2 text-xs font-mono bg-white border rounded focus:outline-none ${
                        exprDraft.trim() && !exprValidation.valid
                          ? 'border-rose-400 focus:border-rose-500'
                          : exprDraft.trim() && exprValidation.valid
                          ? 'border-emerald-400 focus:border-emerald-500'
                          : 'border-slate-300 focus:border-blue-500'
                      }`}
                    />
                    {!exprDraft.trim() ? (
                      <p className="text-[10px] text-slate-500 leading-snug">
                        Supports <code className="font-mono">+ - * / ( )</code>, numbers, and field
                        names. Click a field chip below to insert (spaces escaped with{' '}
                        <code className="font-mono">\ </code>).
                      </p>
                    ) : exprValidation.valid ? (
                      <div className="flex items-center gap-1 text-[10px] font-medium text-emerald-700">
                        <CheckCircle2 className="w-3 h-3 shrink-0" />
                        <span>
                          Valid formula
                          {exprValidation.sourceFieldNames.length > 0
                            ? ` · References ${exprValidation.sourceFieldNames.length} field${
                                exprValidation.sourceFieldNames.length === 1 ? '' : 's'
                              }`
                            : ' · Constant expression'}
                        </span>
                      </div>
                    ) : (
                      <div className="flex items-start gap-1 text-[10px] font-medium text-rose-700 leading-snug">
                        <XCircle className="w-3 h-3 shrink-0 mt-0.5" />
                        <span>{exprValidation.error || 'Invalid formula syntax'}</span>
                      </div>
                    )}
                  </div>

                  {/* Clickable field-name chips */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                        Insert Field Name
                      </span>
                      {exprDraft.trim() && (
                        <button
                          type="button"
                          onClick={() => handleExprChange('')}
                          className="text-[10px] font-medium text-blue-600 hover:underline"
                        >
                          Clear formula
                        </button>
                      )}
                    </div>

                    {availableSourceFields.length > 6 && (
                      <div className="relative">
                        <Search className="w-3 h-3 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={fieldSearch}
                          onChange={(e) => setFieldSearch(e.target.value)}
                          placeholder="Filter fields..."
                          className="w-full h-[24px] pl-6 pr-2 text-[11px] bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                        />
                      </div>
                    )}

                    <div className="max-h-[116px] overflow-y-auto p-1.5 rounded border border-slate-200 bg-white flex flex-wrap gap-1">
                      {filteredSourceFields.length === 0 ? (
                        <div className="w-full py-2 text-[11px] text-slate-400 text-center">
                          {availableSourceFields.length === 0
                            ? 'No other named form fields in this document.'
                            : 'No fields match your filter.'}
                        </div>
                      ) : (
                        filteredSourceFields.map((item) => {
                          const isReferenced = selectedSourceSet.has(item.fieldName);
                          return (
                            <button
                              key={item.fieldName}
                              type="button"
                              title={`Insert ${item.fieldName}`}
                              onClick={() =>
                                handleInsertFormulaToken(
                                  formatSimplifiedFieldNameToken(item.fieldName)
                                )
                              }
                              className={`px-1.5 py-0.5 rounded border text-[10px] font-mono truncate max-w-full transition-colors ${
                                isReferenced
                                  ? 'bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100'
                                  : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-800'
                              }`}
                            >
                              {item.fieldName}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                      Source Fields ({calculationRule.sourceFieldNames.length} selected)
                    </span>
                    {calculationRule.sourceFieldNames.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          commitCalculationRule({ ...calculationRule, sourceFieldNames: [] })
                        }
                        className="text-[10px] font-medium text-blue-600 hover:underline"
                      >
                        Clear selection
                      </button>
                    )}
                  </div>

                  {/* Search input */}
                  <div className="relative">
                    <Search className="w-3 h-3 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={fieldSearch}
                      onChange={(e) => setFieldSearch(e.target.value)}
                      placeholder="Filter fields by label or name..."
                      className="w-full h-[26px] pl-6 pr-2 text-[11px] bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  {/* Checklist */}
                  <div className="max-h-[150px] overflow-y-auto rounded border border-slate-200 bg-white divide-y divide-slate-100">
                    {filteredSourceFields.length === 0 ? (
                      <div className="px-2.5 py-3 text-[11px] text-slate-400 text-center">
                        {availableSourceFields.length === 0
                          ? 'No other named form fields in this document.'
                          : 'No fields match your filter.'}
                      </div>
                    ) : (
                      filteredSourceFields.map((item) => {
                        const isChecked = selectedSourceSet.has(item.fieldName);
                        const showQualifiedSub =
                          item.displayLabel.trim() !== item.fieldName.trim();
                        return (
                          <label
                            key={item.fieldName}
                            className={`flex items-start gap-2 px-2 py-1.5 cursor-pointer transition-colors ${
                              isChecked ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => handleToggleSourceField(item.fieldName)}
                              className="w-3.5 h-3.5 mt-0.5 accent-blue-600 rounded shrink-0"
                            />
                            <div className="min-w-0 flex-1 leading-tight">
                              <div className="text-[11px] font-medium text-slate-800 truncate">
                                {item.displayLabel}
                              </div>
                              {showQualifiedSub && (
                                <div className="text-[10px] font-mono text-slate-500 truncate">
                                  {item.fieldName}
                                </div>
                              )}
                            </div>
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              {/* Opt-in Read-Only recommendation */}
              <label className="flex items-start gap-2 px-2 py-1.5 rounded bg-blue-50/70 border border-blue-200/80 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(formField?.readOnly)}
                  onChange={(e) => onChangeFormField({ readOnly: e.target.checked })}
                  className="w-3.5 h-3.5 mt-0.5 accent-blue-600 rounded shrink-0"
                />
                <div className="leading-tight">
                  <div className="flex items-center gap-1 text-[11px] font-medium text-slate-800">
                    <Lock className="w-3 h-3 text-blue-600 shrink-0" />
                    <span>Mark field Read-Only</span>
                  </div>
                  <div className="text-[10px] text-slate-600">
                    Recommended so users don&apos;t accidentally type over a calculated total.
                  </div>
                </div>
              </label>
            </>
          )}

          {/* Calculation Order (/CO) Controls (shown when document has 2+ calculated fields) */}
          {orderedCalcFields.length >= 2 && onChangeCalculationOrder && (
            <div className="pt-2 border-t border-slate-200/80 space-y-1.5">
              <button
                type="button"
                onClick={() => setCalcOrderExpanded((v) => !v)}
                className="w-full flex items-center justify-between gap-1 text-[11px] font-semibold text-slate-700 hover:text-blue-700 transition-colors"
              >
                <span className="flex items-center gap-1">
                  {calcOrderExpanded ? (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                  )}
                  <span>
                    Calculation Order (<code className="font-mono text-[10px]">/CO</code>)
                  </span>
                </span>
                <span className="text-[10px] font-normal text-slate-500">
                  {orderedCalcFields.length} fields
                </span>
              </button>

              {calcOrderExpanded && (
                <div className="rounded border border-slate-200 bg-white divide-y divide-slate-100 max-h-[150px] overflow-y-auto">
                  {orderedCalcFields.map((item, idx) => {
                    const isSelf = item.fieldName === trimmedSelfName;
                    return (
                      <div
                        key={item.fieldName}
                        className={`flex items-center gap-1.5 px-2 py-1 ${
                          isSelf ? 'bg-blue-50/70' : ''
                        }`}
                      >
                        <span className="w-4 text-[10px] font-mono text-slate-400 text-right shrink-0">
                          {idx + 1}.
                        </span>
                        <div className="min-w-0 flex-1 leading-tight">
                          <div className="text-[11px] font-medium text-slate-800 truncate">
                            {item.displayLabel}
                            {isSelf && (
                              <span className="ml-1 text-[9px] font-semibold text-blue-600">
                                (this field)
                              </span>
                            )}
                          </div>
                          {item.displayLabel !== item.fieldName && (
                            <div className="text-[9px] font-mono text-slate-400 truncate">
                              {item.fieldName}
                            </div>
                          )}
                        </div>
                        <span className="px-1 py-0.5 rounded bg-slate-100 text-[9px] font-mono text-slate-600 shrink-0">
                          {item.op}
                        </span>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveCalcOrder(idx, -1)}
                            title="Move earlier in calculation order"
                            className="p-0.5 rounded hover:bg-slate-100 disabled:opacity-30 disabled:cursor-not-allowed text-slate-600"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === orderedCalcFields.length - 1}
                            onClick={() => handleMoveCalcOrder(idx, 1)}
                            title="Move later in calculation order"
                            className="p-0.5 rounded hover:bg-slate-100 disabled:opacity-30 disabled:cursor-not-allowed text-slate-600"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
