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

export interface FormFormatCalcControlsProps {
  /** Qualified /T name of the field currently being edited */
  fieldName?: string;
  /** Current FormFieldConfig for the field */
  formField?: FormFieldConfig;
  /** All document annotations (for source field picker and /CO ordering) */
  allAnnotations: PdfAnnotation[];
  /** Current document /AcroForm /CO order */
  calculationOrder?: string[];
  /** Emits FormFieldConfig patch when format, validation, calculation, rawAaScripts, or readOnly changes */
  onChangeFormField: (patch: Partial<FormFieldConfig>) => void;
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
  allAnnotations,
  calculationOrder,
  onChangeFormField,
  onChangeCalculationOrder,
  section = 'all',
  compact = false,
}) => {
  const showFormat = section === 'all' || section === 'both' || section === 'format';
  const showCalculate = section === 'all' || section === 'both' || section === 'calculate';

  const formatRule: FormFormatRule = formField?.formatRule ?? { kind: 'none' };
  const validationRule = formField?.validationRule;
  const calculationRule = formField?.calculationRule;
  const rawAaScripts = formField?.rawAaScripts;
  const trimmedSelfName = fieldName.trim();

  // Detect custom (non-standard) PDF JS in the relevant /AA slots
  const hasCustomJs = useMemo(() => {
    if (!rawAaScripts) return false;
    const scriptsToCheck: Array<string | undefined> = [];
    if (showFormat) {
      scriptsToCheck.push(rawAaScripts.F, rawAaScripts.K, rawAaScripts.V);
    }
    if (showCalculate) {
      scriptsToCheck.push(rawAaScripts.C);
    }
    return scriptsToCheck.some((s) => Boolean(s && s.trim()) && !isStandardAcrobatScript(s));
  }, [rawAaScripts, showCalculate, showFormat]);

  // Custom currency selector UI state
  const currentCurrency = formatRule.kind === 'number' ? formatRule.currency : '';
  const isPresetCurrency = (CURRENCY_PRESETS as readonly string[]).includes(currentCurrency);
  const [customCurrencyMode, setCustomCurrencyMode] = useState(
    () => formatRule.kind === 'number' && !isPresetCurrency
  );

  useEffect(() => {
    if (formatRule.kind === 'number' && !isPresetCurrency) {
      setCustomCurrencyMode(true);
    }
  }, [formatRule.kind, isPresetCurrency]);

  // Min/Max validation draft inputs so typing "-" or "0." feels smooth
  const [minDraft, setMinDraft] = useState<string>(() =>
    validationRule?.min !== undefined ? String(validationRule.min) : ''
  );
  const [maxDraft, setMaxDraft] = useState<string>(() =>
    validationRule?.max !== undefined ? String(validationRule.max) : ''
  );

  useEffect(() => {
    const extMin = validationRule?.min !== undefined ? String(validationRule.min) : '';
    const extMax = validationRule?.max !== undefined ? String(validationRule.max) : '';
    setMinDraft((prev) => (parseOptionalNumber(prev) === validationRule?.min ? prev : extMin));
    setMaxDraft((prev) => (parseOptionalNumber(prev) === validationRule?.max ? prev : extMax));
  }, [validationRule?.min, validationRule?.max]);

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

  const commitFormatRule = (nextRule: FormFormatRule) => {
    const isNumericKind = nextRule.kind === 'number' || nextRule.kind === 'percent';
    const nextValidation = isNumericKind ? validationRule : undefined;
    const nextConfig: FormFieldConfig = {
      ...(formField || {}),
      formatRule: nextRule.kind === 'none' ? undefined : nextRule,
      validationRule: nextValidation,
    };
    const nextRawAa = buildUpdatedAaScripts(rawAaScripts, 'format', {
      ...nextConfig,
      formatRule: nextRule,
    });
    onChangeFormField({
      formatRule: nextRule.kind === 'none' ? undefined : nextRule,
      ...(isNumericKind ? {} : { validationRule: undefined }),
      rawAaScripts: nextRawAa,
    });
  };

  const commitValidationRule = (nextMin: number | undefined, nextMax: number | undefined) => {
    const nextVal: FormValidationRule | undefined =
      nextMin !== undefined || nextMax !== undefined
        ? {
            min: nextMin,
            max: nextMax,
            includeMin: true,
            includeMax: true,
          }
        : undefined;
    const nextConfig: FormFieldConfig = {
      ...(formField || {}),
      validationRule: nextVal,
    };
    const nextRawAa = buildUpdatedAaScripts(rawAaScripts, 'validation', nextConfig);
    onChangeFormField({
      validationRule: nextVal,
      rawAaScripts: nextRawAa,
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

  // Format live preview string
  const formatPreview = useMemo(() => {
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
  }, [formatRule]);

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
            <label className="flex-1 min-w-0 space-y-1">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                Format Category
              </span>
              <select
                value={formatRule.kind}
                onChange={(e) => {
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
                className="w-full h-[28px] px-2 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
              >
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

          {/* Number / Currency Options */}
          {formatRule.kind === 'number' && (
            <div className="space-y-2 pt-0.5">
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[10px] font-medium text-slate-600">Decimals</span>
                  <select
                    value={Math.max(0, Math.min(4, formatRule.decimals))}
                    onChange={(e) =>
                      commitFormatRule({ ...formatRule, decimals: Number(e.target.value) })
                    }
                    className="w-full h-[26px] px-1.5 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                  >
                    {[0, 1, 2, 3, 4].map((d) => (
                      <option key={d} value={d}>
                        {d} decimal{d === 1 ? '' : 's'}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[10px] font-medium text-slate-600">Separator Style</span>
                  <select
                    value={Math.max(0, Math.min(3, formatRule.sepStyle))}
                    onChange={(e) =>
                      commitFormatRule({ ...formatRule, sepStyle: Number(e.target.value) })
                    }
                    className="w-full h-[26px] px-1.5 text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                  >
                    {SEP_STYLE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[10px] font-medium text-slate-600">Currency Symbol</span>
                  <select
                    value={customCurrencyMode ? '__custom__' : currentCurrency}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '__custom__') {
                        setCustomCurrencyMode(true);
                        if (!formatRule.currency) {
                          commitFormatRule({ ...formatRule, currency: '$' });
                        }
                      } else {
                        setCustomCurrencyMode(false);
                        commitFormatRule({ ...formatRule, currency: val });
                      }
                    }}
                    className="w-full h-[26px] px-1.5 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                  >
                    <option value="">None</option>
                    <option value="$">$ (USD)</option>
                    <option value="€">€ (EUR)</option>
                    <option value="£">£ (GBP)</option>
                    <option value="¥">¥ (JPY)</option>
                    <option value="__custom__">Custom...</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[10px] font-medium text-slate-600">Negative Style</span>
                  <select
                    value={formatRule.negStyle === 2 || formatRule.negStyle === 3 ? 2 : 0}
                    onChange={(e) =>
                      commitFormatRule({ ...formatRule, negStyle: Number(e.target.value) })
                    }
                    className="w-full h-[26px] px-1.5 text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                  >
                    <option value={0}>-123</option>
                    <option value={2}>(123)</option>
                  </select>
                </label>
              </div>

              {(customCurrencyMode || formatRule.currency) && (
                <div className="grid grid-cols-2 gap-2">
                  {customCurrencyMode ? (
                    <label className="space-y-1">
                      <span className="text-[10px] font-medium text-slate-600">Custom Symbol</span>
                      <input
                        type="text"
                        maxLength={8}
                        value={formatRule.currency}
                        onChange={(e) =>
                          commitFormatRule({ ...formatRule, currency: e.target.value })
                        }
                        placeholder="e.g. CHF "
                        className="w-full h-[26px] px-2 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                      />
                    </label>
                  ) : (
                    <div />
                  )}
                  <div className="space-y-1">
                    <span className="block text-[10px] font-medium text-slate-600">
                      Symbol Position
                    </span>
                    <div className="grid grid-cols-2 rounded border border-slate-300 overflow-hidden bg-white">
                      <button
                        type="button"
                        onClick={() => commitFormatRule({ ...formatRule, currencyPrepend: true })}
                        className={`h-[24px] text-[11px] font-medium transition-colors ${
                          formatRule.currencyPrepend
                            ? 'bg-blue-600 text-white'
                            : 'text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        Before
                      </button>
                      <button
                        type="button"
                        onClick={() => commitFormatRule({ ...formatRule, currencyPrepend: false })}
                        className={`h-[24px] text-[11px] font-medium transition-colors border-l border-slate-300 ${
                          !formatRule.currencyPrepend
                            ? 'bg-blue-600 text-white'
                            : 'text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        After
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Percentage Options */}
          {formatRule.kind === 'percent' && (
            <div className="grid grid-cols-2 gap-2 pt-0.5">
              <label className="space-y-1">
                <span className="text-[10px] font-medium text-slate-600">Decimals</span>
                <select
                  value={Math.max(0, Math.min(4, formatRule.decimals))}
                  onChange={(e) =>
                    commitFormatRule({ ...formatRule, decimals: Number(e.target.value) })
                  }
                  className="w-full h-[26px] px-1.5 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                >
                  {[0, 1, 2, 3, 4].map((d) => (
                    <option key={d} value={d}>
                      {d} decimal{d === 1 ? '' : 's'}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-[10px] font-medium text-slate-600">Separator Style</span>
                <select
                  value={Math.max(0, Math.min(3, formatRule.sepStyle))}
                  onChange={(e) =>
                    commitFormatRule({ ...formatRule, sepStyle: Number(e.target.value) })
                  }
                  className="w-full h-[26px] px-1.5 text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                >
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
          {formatRule.kind === 'date' && (
            <div className="space-y-2 pt-0.5">
              <label className="block space-y-1">
                <span className="text-[10px] font-medium text-slate-600">Date Format Preset</span>
                <select
                  value={isDatePreset ? formatRule.format : '__custom__'}
                  onChange={(e) => {
                    if (e.target.value !== '__custom__') {
                      commitFormatRule({ kind: 'date', format: e.target.value });
                    }
                  }}
                  className="w-full h-[26px] px-1.5 text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                >
                  {DATE_PRESETS.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                  {!isDatePreset && <option value="__custom__">Custom ({formatRule.format})</option>}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-[10px] font-medium text-slate-600">
                  Custom Date Pattern
                </span>
                <input
                  type="text"
                  value={formatRule.format}
                  onChange={(e) =>
                    commitFormatRule({ kind: 'date', format: e.target.value })
                  }
                  placeholder="e.g. mm/dd/yyyy"
                  className="w-full h-[26px] px-2 text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                />
              </label>
            </div>
          )}

          {/* Special Format Options */}
          {formatRule.kind === 'special' && (
            <label className="block space-y-1 pt-0.5">
              <span className="text-[10px] font-medium text-slate-600">Special Mask</span>
              <select
                value={formatRule.subtype}
                onChange={(e) =>
                  commitFormatRule({
                    kind: 'special',
                    subtype: e.target.value as 'zip' | 'zip4' | 'phone' | 'ssn',
                  })
                }
                className="w-full h-[26px] px-1.5 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
              >
                {SPECIAL_SUBTYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          {/* Range Validation Section (Number & Percentage only) */}
          {(formatRule.kind === 'number' || formatRule.kind === 'percent') && (
            <div className="pt-2 border-t border-slate-200/80 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  Range Validation (Optional)
                </span>
                {(validationRule?.min !== undefined || validationRule?.max !== undefined) && (
                  <button
                    type="button"
                    onClick={() => {
                      setMinDraft('');
                      setMaxDraft('');
                      commitValidationRule(undefined, undefined);
                    }}
                    className="text-[10px] font-medium text-blue-600 hover:underline"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-0.5">
                  <span className="text-[10px] font-medium text-slate-600">Min</span>
                  <input
                    type="number"
                    step="any"
                    value={minDraft}
                    placeholder="No min"
                    onChange={(e) => {
                      const raw = e.target.value;
                      setMinDraft(raw);
                      if (raw.trim() === '') {
                        commitValidationRule(undefined, validationRule?.max);
                      } else {
                        const parsed = parseOptionalNumber(raw);
                        if (parsed !== undefined) {
                          commitValidationRule(parsed, validationRule?.max);
                        }
                      }
                    }}
                    className="w-full h-[26px] px-2 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                  />
                </label>

                <label className="space-y-0.5">
                  <span className="text-[10px] font-medium text-slate-600">Max</span>
                  <input
                    type="number"
                    step="any"
                    value={maxDraft}
                    placeholder="No max"
                    onChange={(e) => {
                      const raw = e.target.value;
                      setMaxDraft(raw);
                      if (raw.trim() === '') {
                        commitValidationRule(validationRule?.min, undefined);
                      } else {
                        const parsed = parseOptionalNumber(raw);
                        if (parsed !== undefined) {
                          commitValidationRule(validationRule?.min, parsed);
                        }
                      }
                    }}
                    className="w-full h-[26px] px-2 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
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
