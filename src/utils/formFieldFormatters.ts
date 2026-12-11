import type {
  FormCalculationRule,
  FormFieldConfig,
  FormFormatRule,
  FormRawAaScripts,
  FormValidationRule,
  PdfAnnotation,
} from '../types/pdf';

const LEGACY_AFDATE_FORMATS: Record<number, string> = {
  0: 'm/d',
  1: 'm/d/yy',
  2: 'mm/dd/yy',
  3: 'mm/yy',
  4: 'd-mmm',
  5: 'd-mmm-yy',
  6: 'dd-mmm-yy',
  7: 'yy-mm-dd',
  8: 'mmm-yy',
  9: 'mmmm-yy',
  10: 'mmm d, yyyy',
  11: 'mmmm d, yyyy',
  12: 'm/d/yy h:MM tt',
  13: 'm/d/yy HH:MM',
  14: 'mm/dd/yyyy',
};

const SPECIAL_SUBTYPES: Array<'zip' | 'zip4' | 'phone' | 'ssn'> = [
  'zip',
  'zip4',
  'phone',
  'ssn',
];

const MONTH_NAMES_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const MONTH_NAMES_FULL = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const MONTH_LOOKUP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

/**
 * Strips leading/trailing whitespace, line/block comments, and optional trailing semicolons
 * from a single Acrobat /AA JavaScript snippet. Never uses eval or Function.
 */
function stripJsCommentsAndTrim(script?: string): string {
  if (!script) return '';
  let out = '';
  let i = 0;
  let inQuote: '"' | "'" | null = null;
  while (i < script.length) {
    const ch = script[i];
    const next = script[i + 1];
    if (inQuote) {
      out += ch;
      if (ch === '\\' && i + 1 < script.length) {
        out += script[i + 1];
        i += 2;
        continue;
      }
      if (ch === inQuote) {
        inQuote = null;
      }
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < script.length && script[i] !== '\n' && script[i] !== '\r') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < script.length && !(script[i] === '*' && script[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out.trim().replace(/;+\s*$/, '').trim();
}

/**
 * Splits a comma-separated argument list while respecting string literals and nested parentheses/brackets.
 */
function splitJsArgs(argsText: string): string[] {
  const args: string[] = [];
  let cur = '';
  let inQuote: '"' | "'" | null = null;
  let parenDepth = 0;
  let bracketDepth = 0;
  for (let i = 0; i < argsText.length; i++) {
    const ch = argsText[i];
    if (inQuote) {
      cur += ch;
      if (ch === '\\' && i + 1 < argsText.length) {
        cur += argsText[i + 1];
        i += 1;
        continue;
      }
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      cur += ch;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      cur += ch;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      cur += ch;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      cur += ch;
      continue;
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      cur += ch;
      continue;
    }
    if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
      args.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim().length > 0 || args.length > 0) {
    args.push(cur.trim());
  }
  return args;
}

function unquoteJsString(token: string): string | null {
  const trimmed = token.trim();
  if (trimmed.length < 2) return null;
  const quote = trimmed[0];
  if ((quote !== '"' && quote !== "'") || trimmed[trimmed.length - 1] !== quote) {
    return null;
  }
  const inner = trimmed.slice(1, -1);
  let out = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '\\' && i + 1 < inner.length) {
      const nxt = inner[i + 1];
      if (nxt === 'u' && /^[0-9a-fA-F]{4}$/.test(inner.slice(i + 2, i + 6))) {
        out += String.fromCharCode(parseInt(inner.slice(i + 2, i + 6), 16));
        i += 5;
        continue;
      }
      if (nxt === 'x' && /^[0-9a-fA-F]{2}$/.test(inner.slice(i + 2, i + 4))) {
        out += String.fromCharCode(parseInt(inner.slice(i + 2, i + 4), 16));
        i += 3;
        continue;
      }
      if (nxt === 'n') out += '\n';
      else if (nxt === 'r') out += '\r';
      else if (nxt === 't') out += '\t';
      else out += nxt;
      i += 1;
      continue;
    }
    out += ch;
  }
  return out;
}

function quoteJsString(str: string): string {
  const escaped = str
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
  return `"${escaped}"`;
}

function parseJsNumber(token: string): number | null {
  const trimmed = token.trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

function parseJsBoolean(token: string): boolean | null {
  const trimmed = token.trim().toLowerCase();
  if (trimmed === 'true' || trimmed === '1') return true;
  if (trimmed === 'false' || trimmed === '0') return false;
  return null;
}

function matchSingleFunctionCall(
  script: string | undefined,
  allowedNames: string[]
): { name: string; args: string[] } | null {
  const cleaned = stripJsCommentsAndTrim(script);
  if (!cleaned) return null;
  const openIdx = cleaned.indexOf('(');
  if (openIdx <= 0 || !cleaned.endsWith(')')) return null;
  const fnName = cleaned.slice(0, openIdx).trim();
  if (!allowedNames.includes(fnName)) return null;

  // Verify the opening '(' at openIdx matches the final ')' at cleaned.length - 1
  let depth = 0;
  let inQuote: '"' | "'" | null = null;
  for (let i = openIdx; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0 && i !== cleaned.length - 1) {
        return null; // Extra trailing tokens or chained statements
      }
    }
  }
  if (depth !== 0 || inQuote !== null) return null;

  const argsRaw = cleaned.slice(openIdx + 1, -1).trim();
  return {
    name: fnName,
    args: argsRaw.length === 0 ? [] : splitJsArgs(argsRaw),
  };
}

/**
 * Parses standard Acrobat /AA /F format scripts into a structured FormFormatRule.
 */
export function parseAcrobatFormatScript(script?: string): FormFormatRule | null {
  const call = matchSingleFunctionCall(script, [
    'AFNumber_Format',
    'AFPercent_Format',
    'AFDate_FormatEx',
    'AFDate_Format',
    'AFSpecial_Format',
  ]);
  if (!call) return null;

  if (call.name === 'AFNumber_Format') {
    if (call.args.length < 6) return null;
    const decimals = parseJsNumber(call.args[0]);
    const sepStyle = parseJsNumber(call.args[1]);
    const negStyle = parseJsNumber(call.args[2]);
    const currency = unquoteJsString(call.args[4]);
    const currencyPrepend = parseJsBoolean(call.args[5]);
    if (
      decimals === null ||
      sepStyle === null ||
      negStyle === null ||
      currency === null ||
      currencyPrepend === null
    ) {
      return null;
    }
    return {
      kind: 'number',
      decimals: Math.max(0, Math.min(10, Math.round(decimals))),
      sepStyle: Math.max(0, Math.min(4, Math.round(sepStyle))),
      negStyle: Math.max(0, Math.min(3, Math.round(negStyle))),
      currency,
      currencyPrepend,
    };
  }

  if (call.name === 'AFPercent_Format') {
    if (call.args.length < 2) return null;
    const decimals = parseJsNumber(call.args[0]);
    const sepStyle = parseJsNumber(call.args[1]);
    if (decimals === null || sepStyle === null) return null;
    return {
      kind: 'percent',
      decimals: Math.max(0, Math.min(10, Math.round(decimals))),
      sepStyle: Math.max(0, Math.min(4, Math.round(sepStyle))),
    };
  }

  if (call.name === 'AFDate_FormatEx') {
    if (call.args.length < 1) return null;
    const fmt = unquoteJsString(call.args[0]);
    if (!fmt) return null;
    return { kind: 'date', format: fmt };
  }

  if (call.name === 'AFDate_Format') {
    if (call.args.length < 1) return null;
    const idx = parseJsNumber(call.args[0]);
    if (idx === null) return null;
    const mapped = LEGACY_AFDATE_FORMATS[Math.round(idx)];
    if (!mapped) return null;
    return { kind: 'date', format: mapped };
  }

  if (call.name === 'AFSpecial_Format') {
    if (call.args.length < 1) return null;
    const idx = parseJsNumber(call.args[0]);
    if (idx === null) return null;
    const subtype = SPECIAL_SUBTYPES[Math.round(idx)];
    if (!subtype) return null;
    return { kind: 'special', subtype };
  }

  return null;
}

/**
 * Parses standard Acrobat /AA /V range validation scripts (`AFRange_Validate`).
 */
export function parseAcrobatValidateScript(script?: string): FormValidationRule | null {
  const call = matchSingleFunctionCall(script, ['AFRange_Validate']);
  if (!call || call.args.length < 4) return null;
  const bGreater = parseJsBoolean(call.args[0]);
  const nGreater = parseJsNumber(call.args[1]);
  const bLess = parseJsBoolean(call.args[2]);
  const nLess = parseJsNumber(call.args[3]);
  if (bGreater === null || bLess === null) return null;

  const rule: FormValidationRule = {};
  if (bGreater && nGreater !== null) {
    rule.min = nGreater;
    rule.includeMin = true;
  }
  if (bLess && nLess !== null) {
    rule.max = nLess;
    rule.includeMax = true;
  }
  if (rule.min === undefined && rule.max === undefined) return null;
  return rule;
}

/**
 * Parses standard Acrobat /AA /C calculation scripts (`AFSimple_Calculate`).
 * Supports both `new Array("Field1", "Field2")` and `["Field1", "Field2"]`.
 */
export function parseAcrobatCalculateScript(script?: string): FormCalculationRule | null {
  const call = matchSingleFunctionCall(script, ['AFSimple_Calculate']);
  if (!call || call.args.length < 2) return null;

  const rawOp = unquoteJsString(call.args[0]);
  if (!rawOp) return null;
  const op = rawOp.trim().toUpperCase();
  if (op !== 'SUM' && op !== 'AVG' && op !== 'PRD' && op !== 'MIN' && op !== 'MAX') {
    return null;
  }

  const listExpr = call.args[1].trim();
  let innerArgsText: string | null = null;
  const newArrayMatch = /^new\s+Array\s*\(([\s\S]*)\)$/.exec(listExpr);
  if (newArrayMatch) {
    innerArgsText = newArrayMatch[1].trim();
  } else if (listExpr.startsWith('[') && listExpr.endsWith(']')) {
    innerArgsText = listExpr.slice(1, -1).trim();
  }
  if (innerArgsText === null) return null;

  const sourceFieldNames: string[] = [];
  if (innerArgsText.length > 0) {
    const items = splitJsArgs(innerArgsText);
    for (const item of items) {
      if (!item) continue;
      const name = unquoteJsString(item);
      if (name === null) return null;
      if (name.trim()) sourceFieldNames.push(name.trim());
    }
  }

  return { op, sourceFieldNames };
}

/**
 * Returns `true` if a PDF `/AA` script is empty or strictly matches one of the
 * supported built-in Acrobat `AF*` format, keystroke, validate, or calculate helpers.
 * Returns `false` for any custom user JavaScript.
 */
export function isStandardAcrobatScript(script?: string): boolean {
  const cleaned = stripJsCommentsAndTrim(script);
  if (!cleaned) return true;
  if (parseAcrobatFormatScript(cleaned)) return true;
  if (parseAcrobatValidateScript(cleaned)) return true;
  if (parseAcrobatCalculateScript(cleaned)) return true;

  const keystrokeCall = matchSingleFunctionCall(cleaned, [
    'AFNumber_Keystroke',
    'AFPercent_Keystroke',
    'AFDate_KeystrokeEx',
    'AFDate_Keystroke',
    'AFSpecial_Keystroke',
  ]);
  if (!keystrokeCall) return false;

  if (keystrokeCall.name === 'AFNumber_Keystroke') {
    return (
      keystrokeCall.args.length >= 6 &&
      parseJsNumber(keystrokeCall.args[0]) !== null &&
      parseJsNumber(keystrokeCall.args[1]) !== null &&
      parseJsNumber(keystrokeCall.args[2]) !== null &&
      unquoteJsString(keystrokeCall.args[4]) !== null &&
      parseJsBoolean(keystrokeCall.args[5]) !== null
    );
  }
  if (keystrokeCall.name === 'AFPercent_Keystroke') {
    return (
      keystrokeCall.args.length >= 2 &&
      parseJsNumber(keystrokeCall.args[0]) !== null &&
      parseJsNumber(keystrokeCall.args[1]) !== null
    );
  }
  if (keystrokeCall.name === 'AFDate_KeystrokeEx') {
    return keystrokeCall.args.length >= 1 && unquoteJsString(keystrokeCall.args[0]) !== null;
  }
  if (keystrokeCall.name === 'AFDate_Keystroke') {
    return keystrokeCall.args.length >= 1 && parseJsNumber(keystrokeCall.args[0]) !== null;
  }
  if (keystrokeCall.name === 'AFSpecial_Keystroke') {
    const idx = keystrokeCall.args.length >= 1 ? parseJsNumber(keystrokeCall.args[0]) : null;
    return idx !== null && SPECIAL_SUBTYPES[Math.round(idx)] !== undefined;
  }
  return false;
}

/**
 * Converts structured formatRule, validationRule, and calculationRule into standard
 * Adobe Acrobat-compatible `/AA` `/F`, `/K`, `/V`, `/C` JS strings, preserving any
 * custom/unparsed entries from `config.rawAaScripts` verbatim.
 */
export function generateAcrobatAaScripts(config?: FormFieldConfig): FormRawAaScripts {
  const out: FormRawAaScripts = {};
  const raw = config?.rawAaScripts;
  if (raw?.F) out.F = raw.F;
  if (raw?.K) out.K = raw.K;
  if (raw?.V) out.V = raw.V;
  if (raw?.C) out.C = raw.C;

  const fmt = config?.formatRule;
  if (fmt) {
    if (fmt.kind === 'none') {
      if (out.F && isStandardAcrobatScript(out.F)) delete out.F;
      if (out.K && isStandardAcrobatScript(out.K)) delete out.K;
    } else if (fmt.kind === 'number') {
      const dec = Math.max(0, Math.min(10, Math.round(fmt.decimals)));
      const sep = Math.max(0, Math.min(4, Math.round(fmt.sepStyle)));
      const neg = Math.max(0, Math.min(3, Math.round(fmt.negStyle)));
      const cur = quoteJsString(fmt.currency || '');
      const prep = fmt.currencyPrepend ? 'true' : 'false';
      out.F = `AFNumber_Format(${dec}, ${sep}, ${neg}, 0, ${cur}, ${prep});`;
      out.K = `AFNumber_Keystroke(${dec}, ${sep}, ${neg}, 0, ${cur}, ${prep});`;
    } else if (fmt.kind === 'percent') {
      const dec = Math.max(0, Math.min(10, Math.round(fmt.decimals)));
      const sep = Math.max(0, Math.min(4, Math.round(fmt.sepStyle)));
      out.F = `AFPercent_Format(${dec}, ${sep});`;
      out.K = `AFPercent_Keystroke(${dec}, ${sep});`;
    } else if (fmt.kind === 'date') {
      const fmtStr = quoteJsString(fmt.format || 'mm/dd/yyyy');
      out.F = `AFDate_FormatEx(${fmtStr});`;
      out.K = `AFDate_KeystrokeEx(${fmtStr});`;
    } else if (fmt.kind === 'special') {
      const idx = Math.max(0, SPECIAL_SUBTYPES.indexOf(fmt.subtype));
      out.F = `AFSpecial_Format(${idx});`;
      out.K = `AFSpecial_Keystroke(${idx});`;
    }
  }

  const val = config?.validationRule;
  if (val && (val.min !== undefined || val.max !== undefined)) {
    const hasMin = val.min !== undefined && Number.isFinite(val.min);
    const hasMax = val.max !== undefined && Number.isFinite(val.max);
    if (hasMin || hasMax) {
      out.V = `AFRange_Validate(${hasMin ? 'true' : 'false'}, ${hasMin ? val.min : 0}, ${
        hasMax ? 'true' : 'false'
      }, ${hasMax ? val.max : 0});`;
    }
  }

  const calc = config?.calculationRule;
  if (calc && calc.sourceFieldNames.length > 0) {
    const arrArgs = calc.sourceFieldNames.map((n) => quoteJsString(n)).join(', ');
    out.C = `AFSimple_Calculate(${quoteJsString(calc.op)}, new Array(${arrArgs}));`;
  }

  return out;
}

/**
 * Parses a numeric value from a raw or formatted form field string
 * (stripping currency symbols, commas/spaces, percent signs, and accounting parentheses).
 */
export function parseNumericFormValue(raw: string): number | null {
  if (!raw) return null;
  let s = raw.trim();
  if (!s) return null;

  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1).trim();
  }

  // Strip common currency symbols, whitespace, apostrophe group separators, and trailing %
  s = s.replace(/[\s$€£¥₹¢%']/g, '');
  if (!s) return null;

  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  if (!s) return null;

  const hasComma = s.includes(',');
  const hasDot = s.includes('.');
  if (hasComma && hasDot) {
    // Whichever appears last is the decimal separator
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  } else if (hasComma) {
    const parts = s.split(',');
    // Single comma with 1-2 trailing digits (or non-3 grouping) treated as decimal comma; otherwise thousands
    if (parts.length === 2 && parts[1].length !== 3) {
      s = `${parts[0]}.${parts[1]}`;
    } else {
      s = s.replace(/,/g, '');
    }
  }

  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

function formatNumberCore(absValue: number, decimals: number, sepStyle: number): string {
  const fixed = absValue.toFixed(Math.max(0, Math.min(10, decimals)));
  const [intPart, fracPart] = fixed.split('.');

  let thousandsSep = ',';
  let decimalSep = '.';
  if (sepStyle === 1) {
    thousandsSep = '';
    decimalSep = '.';
  } else if (sepStyle === 2) {
    thousandsSep = '.';
    decimalSep = ',';
  } else if (sepStyle === 3) {
    thousandsSep = '';
    decimalSep = ',';
  } else if (sepStyle === 4) {
    thousandsSep = "'";
    decimalSep = '.';
  }

  const groupedInt = thousandsSep
    ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, thousandsSep)
    : intPart;

  return fracPart !== undefined ? `${groupedInt}${decimalSep}${fracPart}` : groupedInt;
}

interface ParsedCalendarDate {
  year: number;
  month: number;
  day: number;
}

function normalizeTwoDigitYear(yy: number): number {
  return yy >= 70 ? 1900 + yy : 2000 + yy;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1 || year > 9999) {
    return false;
  }
  const d = new Date(year, month - 1, day);
  return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day;
}

function parseCalendarDate(raw: string): ParsedCalendarDate | null {
  const s = raw.trim();
  if (!s) return null;

  // YYYY-MM-DD or YYYY/MM/DD
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    return isValidCalendarDate(year, month, day) ? { year, month, day } : null;
  }

  // MM/DD/YYYY or M/D/YY or MM-DD-YYYY
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s);
  if (m) {
    const month = Number(m[1]);
    const day = Number(m[2]);
    const rawYear = Number(m[3]);
    const year = m[3].length === 2 ? normalizeTwoDigitYear(rawYear) : rawYear;
    return isValidCalendarDate(year, month, day) ? { year, month, day } : null;
  }

  // "Jan 5, 2026" / "January 5 2026"
  m = /^([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,|\s)+(\d{2}|\d{4})$/.exec(s);
  if (m) {
    const month = MONTH_LOOKUP[m[1].toLowerCase()];
    const day = Number(m[2]);
    const rawYear = Number(m[3]);
    const year = m[3].length === 2 ? normalizeTwoDigitYear(rawYear) : rawYear;
    if (month && isValidCalendarDate(year, month, day)) {
      return { year, month, day };
    }
  }

  // "5-Jan-2026" / "5 Jan 26" / "05-Jan-26"
  m = /^(\d{1,2})[-\s]([A-Za-z]+)\.?[-\s,]+(\d{2}|\d{4})$/.exec(s);
  if (m) {
    const day = Number(m[1]);
    const month = MONTH_LOOKUP[m[2].toLowerCase()];
    const rawYear = Number(m[3]);
    const year = m[3].length === 2 ? normalizeTwoDigitYear(rawYear) : rawYear;
    if (month && isValidCalendarDate(year, month, day)) {
      return { year, month, day };
    }
  }

  return null;
}

function formatCalendarDate(date: ParsedCalendarDate, pattern: string): string {
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const yyyy = String(date.year).padStart(4, '0');
  const yy = yyyy.slice(-2);
  const mmmm = MONTH_NAMES_FULL[date.month - 1] || '';
  const mmm = MONTH_NAMES_SHORT[date.month - 1] || '';
  const mm = pad2(date.month);
  const m = String(date.month);
  const dd = pad2(date.day);
  const d = String(date.day);

  return pattern.replace(
    /yyyy|yy|mmmm|mmm|mm|m|dd|d/gi,
    (tok) => {
      switch (tok.toLowerCase()) {
        case 'yyyy':
          return yyyy;
        case 'yy':
          return yy;
        case 'mmmm':
          return mmmm;
        case 'mmm':
          return mmm;
        case 'mm':
          return mm;
        case 'm':
          return m;
        case 'dd':
          return dd;
        case 'd':
          return d;
        default:
          return tok;
      }
    }
  );
}

/**
 * Formats a raw form field string for display/flattening according to its `FormFormatRule`.
 * Returns `raw` unchanged if empty or unparseable.
 */
export function formatFormFieldValue(raw: string, rule?: FormFormatRule): string {
  if (!raw || !raw.trim() || !rule || rule.kind === 'none') {
    return raw;
  }

  if (rule.kind === 'number') {
    const num = parseNumericFormValue(raw);
    if (num === null) return raw;
    const isNeg = num < 0;
    const core = formatNumberCore(Math.abs(num), rule.decimals, rule.sepStyle);
    const currency = rule.currency || '';
    const withCurrency = currency
      ? rule.currencyPrepend
        ? `${currency}${core}`
        : `${core}${currency}`
      : core;
    if (!isNeg) return withCurrency;
    if (rule.negStyle === 2 || rule.negStyle === 3) {
      return `(${withCurrency})`;
    }
    return `-${withCurrency}`;
  }

  if (rule.kind === 'percent') {
    const trimmed = raw.trim();
    const hadPercentSign = trimmed.endsWith('%');
    const parsed = parseNumericFormValue(trimmed);
    if (parsed === null) return raw;
    const pctVal = hadPercentSign ? parsed : parsed * 100;
    const isNeg = pctVal < 0;
    const core = formatNumberCore(Math.abs(pctVal), rule.decimals, rule.sepStyle);
    return `${isNeg ? '-' : ''}${core}%`;
  }

  if (rule.kind === 'date') {
    const parsed = parseCalendarDate(raw);
    if (!parsed) return raw;
    return formatCalendarDate(parsed, rule.format || 'mm/dd/yyyy');
  }

  if (rule.kind === 'special') {
    const digits = raw.replace(/\D/g, '');
    if (rule.subtype === 'zip') {
      if (digits.length === 5) return digits;
      return raw;
    }
    if (rule.subtype === 'zip4') {
      if (digits.length === 9) return `${digits.slice(0, 5)}-${digits.slice(5)}`;
      if (digits.length === 5) return digits;
      return raw;
    }
    if (rule.subtype === 'phone') {
      if (digits.length === 10) {
        return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
      }
      if (digits.length === 11 && digits.startsWith('1')) {
        return `(${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`;
      }
      if (digits.length === 7) {
        return `${digits.slice(0, 3)}-${digits.slice(3)}`;
      }
      return raw;
    }
    if (rule.subtype === 'ssn') {
      if (digits.length === 9) {
        return `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
      }
      return raw;
    }
  }

  return raw;
}

/**
 * Validates a raw form field value against a numeric `FormValidationRule`.
 */
export function validateFormFieldValue(
  raw: string,
  rule?: FormValidationRule
): { valid: boolean; message?: string } {
  if (!rule || (rule.min === undefined && rule.max === undefined)) {
    return { valid: true };
  }
  if (!raw || !raw.trim()) {
    return { valid: true };
  }
  const num = parseNumericFormValue(raw);
  if (num === null) {
    return { valid: false, message: 'Value must be a valid number.' };
  }

  const minOk =
    rule.min === undefined
      ? true
      : rule.includeMin === false
      ? num > rule.min
      : num >= rule.min;
  const maxOk =
    rule.max === undefined
      ? true
      : rule.includeMax === false
      ? num < rule.max
      : num <= rule.max;

  if (minOk && maxOk) return { valid: true };

  if (rule.min !== undefined && rule.max !== undefined) {
    return {
      valid: false,
      message: `Value must be between ${rule.min} and ${rule.max}.`,
    };
  }
  if (rule.min !== undefined) {
    return {
      valid: false,
      message:
        rule.includeMin === false
          ? `Value must be greater than ${rule.min}.`
          : `Value must be at least ${rule.min}.`,
    };
  }
  return {
    valid: false,
    message:
      rule.includeMax === false
        ? `Value must be less than ${rule.max}.`
        : `Value must be at most ${rule.max}.`,
  };
}

function cleanCalcNumberString(value: number): string {
  if (!Number.isFinite(value)) return '';
  const rounded = Math.round(value * 1e10) / 1e10;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/**
 * Recomputes all calculated form fields in `/AcroForm /CO` order (plus any remaining
 * calculated fields not listed in `calculationOrder`), returning a map of
 * `annotationId -> updatedRawValue` for fields whose value changed (including linked twins).
 */
export function recomputeFormCalculations(
  annotations: PdfAnnotation[],
  calculationOrder?: string[]
): Map<string, string> {
  const byName = new Map<string, PdfAnnotation[]>();
  const calcRuleByName = new Map<string, FormCalculationRule>();
  const currentValueByName = new Map<string, string>();

  for (const annot of annotations) {
    const name = (annot.fieldName || '').trim();
    if (!name) continue;
    const list = byName.get(name);
    if (list) list.push(annot);
    else byName.set(name, [annot]);

    if (annot.formField?.calculationRule && !calcRuleByName.has(name)) {
      calcRuleByName.set(name, annot.formField.calculationRule);
    }

    if (!currentValueByName.has(name)) {
      if (annot.type === 'form-checkbox' || annot.type === 'form-radio') {
        if (annot.formField?.checked) {
          currentValueByName.set(name, annot.formField.exportValue || '1');
        }
      } else {
        currentValueByName.set(name, annot.text || '');
      }
    } else if (
      (annot.type === 'form-checkbox' || annot.type === 'form-radio') &&
      annot.formField?.checked
    ) {
      currentValueByName.set(name, annot.formField.exportValue || '1');
    }
  }

  if (calcRuleByName.size === 0) {
    return new Map();
  }

  const orderedCalcNames: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(calculationOrder)) {
    for (const rawName of calculationOrder) {
      const name = rawName.trim();
      if (name && calcRuleByName.has(name) && !seen.has(name)) {
        seen.add(name);
        orderedCalcNames.push(name);
      }
    }
  }
  for (const name of calcRuleByName.keys()) {
    if (!seen.has(name)) {
      seen.add(name);
      orderedCalcNames.push(name);
    }
  }

  const updates = new Map<string, string>();
  // Bounded pass (max 2 iterations with early exit if stabilized) prevents cycles while resolving dependencies
  const maxPasses = 2;
  for (let pass = 0; pass < maxPasses; pass++) {
    let anyChangedInPass = false;

    for (const targetName of orderedCalcNames) {
      const rule = calcRuleByName.get(targetName);
      if (!rule || rule.sourceFieldNames.length === 0) continue;

      const numericValues: number[] = [];
      for (const rawSrc of rule.sourceFieldNames) {
        const srcName = rawSrc.trim();
        if (!srcName || srcName === targetName) continue;
        const rawVal = currentValueByName.get(srcName);
        if (rawVal === undefined || rawVal.trim() === '') continue;
        const parsed = parseNumericFormValue(rawVal);
        if (parsed !== null) {
          numericValues.push(parsed);
        }
      }

      let computedStr = '';
      if (numericValues.length > 0) {
        let res = 0;
        switch (rule.op) {
          case 'SUM':
            res = numericValues.reduce((acc, v) => acc + v, 0);
            break;
          case 'AVG':
            res = numericValues.reduce((acc, v) => acc + v, 0) / numericValues.length;
            break;
          case 'PRD':
            res = numericValues.reduce((acc, v) => acc * v, 1);
            break;
          case 'MIN':
            res = Math.min(...numericValues);
            break;
          case 'MAX':
            res = Math.max(...numericValues);
            break;
        }
        computedStr = cleanCalcNumberString(res);
      }

      if ((currentValueByName.get(targetName) ?? '') !== computedStr) {
        currentValueByName.set(targetName, computedStr);
        anyChangedInPass = true;
      }

      const targets = byName.get(targetName) || [];
      for (const annot of targets) {
        if ((annot.text || '') !== computedStr) {
          updates.set(annot.id, computedStr);
        } else {
          updates.delete(annot.id);
        }
      }
    }

    if (!anyChangedInPass) break;
  }

  return updates;
}
