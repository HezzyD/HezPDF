import {
  SavedTextDateConfig,
  SavedTextDateFormat,
  SavedTextDateMode,
  SavedTextEntry,
} from '../types/pdf';
import { getLearnedSavedTextScores } from './formAutofillHistory';

export const SAVED_TEXT_DATE_FORMAT_OPTIONS: Array<{
  value: SavedTextDateFormat;
  label: string;
}> = [
  { value: 'MM/DD/YYYY', label: 'MM/DD/YYYY' },
  { value: 'M/D/YYYY', label: 'M/D/YYYY' },
  { value: 'YYYY-MM-DD', label: 'YYYY-MM-DD' },
  { value: 'MMM D, YYYY', label: 'MMM D, YYYY' },
  { value: 'MMMM D, YYYY', label: 'MMMM D, YYYY' },
  { value: 'MMMM Do, YYYY', label: 'MMMM Do, YYYY' },
  { value: 'DD/MM/YYYY', label: 'DD/MM/YYYY' },
  { value: 'MM-DD-YYYY', label: 'MM-DD-YYYY' },
  { value: 'ddd, MMM D, YYYY', label: 'Day, MMM D, YYYY' },
];

const VALID_DATE_FORMATS = new Set<string>(SAVED_TEXT_DATE_FORMAT_OPTIONS.map((o) => o.value));
const VALID_DATE_MODES = new Set<string>([
  'today',
  'offset-days',
  'day-of-week',
  'end-of-week',
  'day-of-month',
  'end-of-month',
  'static',
]);

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = [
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
const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function getDayOrdinalSuffix(day: number): string {
  const mod100 = day % 100;
  if (mod100 >= 11 && mod100 <= 13) return 'th';
  switch (day % 10) {
    case 1:
      return 'st';
    case 2:
      return 'nd';
    case 3:
      return 'rd';
    default:
      return 'th';
  }
}

export function toIsoDateInputValue(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function sanitizeDateConfig(
  raw: unknown,
  fallbackNow: Date = new Date()
): SavedTextDateConfig {
  if (!raw || typeof raw !== 'object') {
    return { mode: 'today' };
  }
  const obj = raw as Partial<SavedTextDateConfig>;
  const mode: SavedTextDateMode =
    typeof obj.mode === 'string' && VALID_DATE_MODES.has(obj.mode)
      ? (obj.mode as SavedTextDateMode)
      : 'today';

  if (mode === 'today') {
    return { mode: 'today' };
  }
  if (mode === 'offset-days') {
    const offsetDays =
      typeof obj.offsetDays === 'number' && Number.isFinite(obj.offsetDays)
        ? Math.max(-36500, Math.min(36500, Math.trunc(obj.offsetDays)))
        : 0;
    return { mode, offsetDays };
  }
  if (mode === 'day-of-week') {
    const weekday =
      typeof obj.weekday === 'number' && Number.isFinite(obj.weekday)
        ? Math.max(0, Math.min(6, Math.trunc(obj.weekday)))
        : 5;
    const weekScope =
      obj.weekScope === 'this-week' || obj.weekScope === 'previous' || obj.weekScope === 'next'
        ? obj.weekScope
        : 'next';
    return { mode, weekday, weekScope };
  }
  if (mode === 'end-of-week') {
    const endOfWeekDay =
      obj.endOfWeekDay === 0 || obj.endOfWeekDay === 5 || obj.endOfWeekDay === 6
        ? obj.endOfWeekDay
        : 6;
    return { mode, endOfWeekDay };
  }
  if (mode === 'day-of-month') {
    const dayOfMonth =
      typeof obj.dayOfMonth === 'number' && Number.isFinite(obj.dayOfMonth)
        ? Math.max(1, Math.min(31, Math.trunc(obj.dayOfMonth)))
        : 1;
    const monthScope =
      obj.monthScope === 'this-month' ||
      obj.monthScope === 'next-month' ||
      obj.monthScope === 'prev-month'
        ? obj.monthScope
        : 'this-month';
    return { mode, dayOfMonth, monthScope };
  }
  if (mode === 'end-of-month') {
    const monthScope =
      obj.monthScope === 'this-month' ||
      obj.monthScope === 'next-month' ||
      obj.monthScope === 'prev-month'
        ? obj.monthScope
        : 'this-month';
    return { mode, monthScope };
  }
  // static
  const staticDate =
    typeof obj.staticDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.staticDate)
      ? obj.staticDate
      : toIsoDateInputValue(fallbackNow);
  return { mode: 'static', staticDate };
}

export function getEffectiveDateConfig(entry: SavedTextEntry): SavedTextDateConfig {
  return sanitizeDateConfig(entry.dateConfig);
}

export function resolveSavedTextDateObject(
  config?: SavedTextDateConfig,
  now: Date = new Date()
): Date {
  const safe = sanitizeDateConfig(config, now);
  const localNoon = (y: number, m: number, d: number) => new Date(y, m, d, 12, 0, 0, 0);
  const baseY = now.getFullYear();
  const baseM = now.getMonth();
  const baseD = now.getDate();
  const base = localNoon(baseY, baseM, baseD);

  switch (safe.mode) {
    case 'today':
      return base;
    case 'offset-days': {
      const offset = Math.trunc(safe.offsetDays ?? 0);
      return localNoon(baseY, baseM, baseD + offset);
    }
    case 'day-of-week': {
      const targetWd = safe.weekday ?? 5;
      const curWd = base.getDay();
      const scope = safe.weekScope || 'next';
      let diff = 0;
      if (scope === 'this-week') {
        diff = targetWd - curWd;
      } else if (scope === 'previous') {
        const back = (curWd - targetWd + 7) % 7;
        diff = -(back === 0 ? 7 : back);
      } else {
        const fwd = (targetWd - curWd + 7) % 7;
        diff = fwd === 0 ? 7 : fwd;
      }
      return localNoon(baseY, baseM, baseD + diff);
    }
    case 'end-of-week': {
      const endWd = safe.endOfWeekDay ?? 6;
      const curWd = base.getDay();
      const diff = (endWd - curWd + 7) % 7;
      return localNoon(baseY, baseM, baseD + diff);
    }
    case 'day-of-month': {
      const delta =
        safe.monthScope === 'next-month' ? 1 : safe.monthScope === 'prev-month' ? -1 : 0;
      const monthFirst = localNoon(baseY, baseM + delta, 1);
      const maxDays = localNoon(monthFirst.getFullYear(), monthFirst.getMonth() + 1, 0).getDate();
      const clampedDay = Math.max(1, Math.min(maxDays, Math.trunc(safe.dayOfMonth ?? 1)));
      return localNoon(monthFirst.getFullYear(), monthFirst.getMonth(), clampedDay);
    }
    case 'end-of-month': {
      const delta =
        safe.monthScope === 'next-month' ? 1 : safe.monthScope === 'prev-month' ? -1 : 0;
      return localNoon(baseY, baseM + delta + 1, 0);
    }
    case 'static': {
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(safe.staticDate || '');
      if (match) {
        const y = Number(match[1]);
        const m = Number(match[2]) - 1;
        const d = Number(match[3]);
        const parsed = localNoon(y, m, d);
        if (!Number.isNaN(parsed.getTime())) {
          return parsed;
        }
      }
      return base;
    }
  }
}

export type SavedTextDateBadge = 'TODAY’S DATE' | 'AUTO DATE' | 'STATIC DATE';

export function getSavedTextDateBadge(entry: SavedTextEntry): SavedTextDateBadge {
  const mode = entry.dateConfig?.mode || 'today';
  if (mode === 'today') return 'TODAY’S DATE';
  if (mode === 'static') return 'STATIC DATE';
  return 'AUTO DATE';
}

export function getSavedTextDateRuleSummary(config?: SavedTextDateConfig): string {
  const safe = sanitizeDateConfig(config);
  switch (safe.mode) {
    case 'today':
      return 'Today’s Date (auto-updating)';
    case 'offset-days': {
      const n = Math.trunc(safe.offsetDays ?? 0);
      if (n === 0) return 'Today (+0 days)';
      return `${n > 0 ? `+${n}` : n} day${Math.abs(n) === 1 ? '' : 's'} from today`;
    }
    case 'day-of-week': {
      const dayName = DAYS_LONG[safe.weekday ?? 5] || 'Friday';
      const scopeLabel =
        safe.weekScope === 'this-week'
          ? 'This week'
          : safe.weekScope === 'previous'
          ? 'Previous'
          : 'Next';
      return `${scopeLabel} ${dayName}`;
    }
    case 'end-of-week': {
      const dayName = DAYS_SHORT[safe.endOfWeekDay ?? 6] || 'Sat';
      return `End of week (${dayName})`;
    }
    case 'day-of-month': {
      const day = safe.dayOfMonth ?? 1;
      const mLabel =
        safe.monthScope === 'next-month'
          ? 'next month'
          : safe.monthScope === 'prev-month'
          ? 'last month'
          : 'this month';
      return `${day}${getDayOrdinalSuffix(day)} of ${mLabel}`;
    }
    case 'end-of-month': {
      const mLabel =
        safe.monthScope === 'next-month'
          ? 'next month'
          : safe.monthScope === 'prev-month'
          ? 'last month'
          : 'this month';
      return `End of ${mLabel}`;
    }
    case 'static':
      return 'Date never changes';
  }
}

export function formatSavedTextDate(
  format: SavedTextDateFormat = 'MM/DD/YYYY',
  date: Date = new Date()
): string {
  const year = date.getFullYear();
  const monthIdx = date.getMonth();
  const monthNum = monthIdx + 1;
  const dayNum = date.getDate();
  const mm = String(monthNum).padStart(2, '0');
  const dd = String(dayNum).padStart(2, '0');

  switch (format) {
    case 'MM/DD/YYYY':
      return `${mm}/${dd}/${year}`;
    case 'M/D/YYYY':
      return `${monthNum}/${dayNum}/${year}`;
    case 'YYYY-MM-DD':
      return `${year}-${mm}-${dd}`;
    case 'MMM D, YYYY':
      return `${MONTHS_SHORT[monthIdx]} ${dayNum}, ${year}`;
    case 'MMMM D, YYYY':
      return `${MONTHS_LONG[monthIdx]} ${dayNum}, ${year}`;
    case 'MMMM Do, YYYY':
      return `${MONTHS_LONG[monthIdx]} ${dayNum}${getDayOrdinalSuffix(dayNum)}, ${year}`;
    case 'DD/MM/YYYY':
      return `${dd}/${mm}/${year}`;
    case 'MM-DD-YYYY':
      return `${mm}-${dd}-${year}`;
    case 'ddd, MMM D, YYYY':
      return `${DAYS_SHORT[date.getDay()]}, ${MONTHS_SHORT[monthIdx]} ${dayNum}, ${year}`;
    default:
      return `${mm}/${dd}/${year}`;
  }
}

export function stripEdgeCommas(value: string): string {
  return value.replace(/^,+\s*|\s*,+$/g, '').trim();
}

export interface AddressUnit {
  index: number; // 0..5 index among non-empty fields
  raw: string; // original user field text (trimmed)
  partial: string; // with leading/trailing commas stripped, periods & internal commas kept
}

export function getAddressUnits(entry: SavedTextEntry): AddressUnit[] {
  const parts = Array.isArray(entry.addressParts) ? entry.addressParts : [];
  const units: AddressUnit[] = [];
  parts.forEach((part) => {
    const trimmed = (part || '').trim();
    if (!trimmed) return;
    units.push({
      index: units.length,
      raw: trimmed,
      partial: stripEdgeCommas(trimmed),
    });
  });
  return units;
}

export function resolveSavedTextEntryValue(
  entry: SavedTextEntry,
  now: Date = new Date()
): string {
  if (entry.kind === 'date') {
    const targetDate = resolveSavedTextDateObject(entry.dateConfig, now);
    return formatSavedTextDate(entry.dateFormat || 'MM/DD/YYYY', targetDate);
  }
  if (entry.kind === 'address') {
    return getAddressUnits(entry)
      .map((u) => u.raw)
      .join(' ');
  }
  return entry.text;
}

export function createDefaultSavedTextEntries(): SavedTextEntry[] {
  return [
    {
      id: 'default-date-mm-dd-yyyy',
      kind: 'date',
      text: '',
      dateFormat: 'MM/DD/YYYY',
      dateConfig: { mode: 'today' },
      visible: true,
      allowSplitting: true,
      isDefaultPreset: true,
    },
    {
      id: 'default-date-mmmm-do-yyyy',
      kind: 'date',
      text: '',
      dateFormat: 'MMMM Do, YYYY',
      dateConfig: { mode: 'today' },
      visible: true,
      allowSplitting: true,
      isDefaultPreset: true,
    },
  ];
}

export function exportSavedTextJson(entries: SavedTextEntry[]): string {
  return JSON.stringify(
    {
      app: 'HezPDF',
      type: 'saved-text-list',
      version: 1,
      exportedAt: new Date().toISOString(),
      entries,
    },
    null,
    2
  );
}

export function parseAndValidateSavedTextImport(
  rawText: string
): { ok: true; entries: SavedTextEntry[] } | { ok: false; error: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: 'Please select a JSON file or paste JSON content to import.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: 'Invalid JSON syntax. Please check the file format and try again.' };
  }

  let rawEntries: unknown;
  if (Array.isArray(parsed)) {
    rawEntries = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (obj.type !== undefined && obj.type !== 'saved-text-list') {
      return {
        ok: false,
        error: `Unsupported file type "${String(obj.type)}". Expected a HezPDF saved-text-list JSON.`,
      };
    }
    if (!Array.isArray(obj.entries)) {
      return {
        ok: false,
        error: 'JSON object must contain an "entries" array of saved text items.',
      };
    }
    rawEntries = obj.entries;
  } else {
    return {
      ok: false,
      error: 'Imported JSON must be an array or an object with an "entries" array.',
    };
  }

  if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
    return { ok: false, error: 'No saved text entries found in the imported data.' };
  }

  const normalized: SavedTextEntry[] = [];
  const usedIds = new Set<string>();

  for (let i = 0; i < rawEntries.length; i++) {
    const item = rawEntries[i];
    const rowLabel = `Entry #${i + 1}`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `${rowLabel} is not a valid object.` };
    }
    const rec = item as Record<string, unknown>;
    if (rec.kind !== 'text' && rec.kind !== 'date' && rec.kind !== 'address') {
      return {
        ok: false,
        error: `${rowLabel} has an invalid kind "${String(rec.kind ?? '')}". Expected "text", "date", or "address".`,
      };
    }

    let id =
      typeof rec.id === 'string' && rec.id.trim().length > 0
        ? rec.id.trim()
        : `saved-${rec.kind}-${Date.now()}-${i}`;
    if (usedIds.has(id)) {
      id = `${id}-${i}-${Math.random().toString(36).slice(2, 6)}`;
    }
    usedIds.add(id);

    const visible = typeof rec.visible === 'boolean' ? rec.visible : true;
    const allowSplitting = typeof rec.allowSplitting === 'boolean' ? rec.allowSplitting : true;

    if (rec.kind === 'text') {
      if (typeof rec.text !== 'string') {
        return { ok: false, error: `${rowLabel} ("text") must include a string "text" property.` };
      }
      normalized.push({
        id,
        kind: 'text',
        text: rec.text,
        visible,
        allowSplitting,
      });
    } else if (rec.kind === 'date') {
      if (
        rec.dateFormat !== undefined &&
        (typeof rec.dateFormat !== 'string' || !VALID_DATE_FORMATS.has(rec.dateFormat))
      ) {
        return {
          ok: false,
          error: `${rowLabel} has unsupported dateFormat "${String(rec.dateFormat)}".`,
        };
      }
      const dateFormat: SavedTextDateFormat =
        typeof rec.dateFormat === 'string'
          ? (rec.dateFormat as SavedTextDateFormat)
          : 'MM/DD/YYYY';
      if (rec.dateConfig !== undefined) {
        if (!rec.dateConfig || typeof rec.dateConfig !== 'object' || Array.isArray(rec.dateConfig)) {
          return { ok: false, error: `${rowLabel} has an invalid "dateConfig" object.` };
        }
        const rawMode = (rec.dateConfig as Record<string, unknown>).mode;
        if (typeof rawMode !== 'string' || !VALID_DATE_MODES.has(rawMode)) {
          return {
            ok: false,
            error: `${rowLabel} has an invalid date mode "${String(rawMode ?? '')}".`,
          };
        }
      }
      normalized.push({
        id,
        kind: 'date',
        text: typeof rec.text === 'string' ? rec.text : '',
        dateFormat,
        dateConfig: sanitizeDateConfig(rec.dateConfig),
        visible,
        allowSplitting,
      });
    } else {
      if (!Array.isArray(rec.addressParts) || rec.addressParts.some((p) => typeof p !== 'string')) {
        return {
          ok: false,
          error: `${rowLabel} ("address") must include an "addressParts" array of strings.`,
        };
      }
      const rawParts: unknown[] = rec.addressParts;
      const addressParts = Array.from({ length: 6 }, (_, idx) =>
        typeof rawParts[idx] === 'string' ? (rawParts[idx] as string) : ''
      );
      normalized.push({
        id,
        kind: 'address',
        text: typeof rec.text === 'string' ? rec.text : '',
        addressParts,
        visible,
        allowSplitting,
      });
    }
  }

  return { ok: true, entries: normalized };
}

export interface SavedTextToken {
  index: number;
  kind: 'word' | 'sep';
  value: string;
}

/**
 * Splits any string using non-alphanumeric delimiters into ordered word and separator tokens.
 */
export function splitSavedTextTokens(input: string): SavedTextToken[] {
  if (!input) return [];
  const matches = input.match(/([A-Za-z0-9]+|[^A-Za-z0-9])/g);
  if (!matches) return [];
  return matches.map((value, index) => ({
    index,
    kind: /^[A-Za-z0-9]+$/.test(value) ? 'word' : 'sep',
    value,
  }));
}

/**
 * Resolves the token range [startIdx..endIdx] and resulting chunk text when hovering/clicking a token:
 * - Word token: selects only that word token.
 * - Separator token: selects the adjacent word tokens on both sides joined by the separator
 *   (e.g. in "aa-bb/cc", hovering "-" yields "aa-bb", hovering "/" yields "bb/cc").
 */
export function resolveHoveredTokenRange(
  tokens: SavedTextToken[],
  tokenIdx: number
): { startIdx: number; endIdx: number; text: string } | null {
  if (tokenIdx < 0 || tokenIdx >= tokens.length) return null;
  const tok = tokens[tokenIdx];
  if (tok.kind === 'word') {
    return { startIdx: tokenIdx, endIdx: tokenIdx, text: tok.value };
  }
  let leftWord = -1;
  for (let i = tokenIdx - 1; i >= 0; i--) {
    if (tokens[i].kind === 'word') {
      leftWord = i;
      break;
    }
  }
  let rightWord = -1;
  for (let i = tokenIdx + 1; i < tokens.length; i++) {
    if (tokens[i].kind === 'word') {
      rightWord = i;
      break;
    }
  }
  const startIdx = leftWord >= 0 ? leftWord : tokenIdx;
  const endIdx = rightWord >= 0 ? rightWord : tokenIdx;
  const text = tokens
    .slice(startIdx, endIdx + 1)
    .map((t) => t.value)
    .join('');
  return { startIdx, endIdx, text };
}

export type AddressUnitSemanticHint = 'street' | 'city' | 'state' | 'zip';

export interface RankedFormSavedTextResult {
  suggested: SavedTextEntry[];
  others: SavedTextEntry[];
  matchedAddressUnitHint?: AddressUnitSemanticHint;
}

/**
 * Finds the best matching address unit index for a semantic address unit hint ('street' | 'city' | 'state' | 'zip').
 * Address entries in HezPDF have up to 6 `addressParts` (typically [Street1, Street2, City, State, Zip, Country]
 * or any user-arranged non-empty parts).
 */
export function findMatchingAddressUnitIndex(
  entry: SavedTextEntry,
  hint?: AddressUnitSemanticHint
): number | null {
  if (!hint || entry.kind !== 'address') return null;
  const units = getAddressUnits(entry);
  if (units.length === 0) return null;

  // Check raw 6-slot addressParts first if present
  const rawParts = Array.isArray(entry.addressParts) ? entry.addressParts : [];

  if (hint === 'zip') {
    for (let i = 0; i < units.length; i++) {
      if (/\b\d{5}(?:-\d{4})?\b|\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/i.test(units[i].partial)) {
        return i;
      }
    }
    if (units.length >= 4) return units.length - 1;
  }

  if (hint === 'state') {
    for (let i = 0; i < units.length; i++) {
      if (/^[A-Za-z]{2}$/.test(units[i].partial.trim())) {
        return i;
      }
    }
    if (rawParts[3]?.trim()) {
      const idx = units.findIndex((u) => u.raw === rawParts[3].trim());
      if (idx >= 0) return idx;
    }
  }

  if (hint === 'street') {
    for (let i = 0; i < units.length; i++) {
      if (
        /^\d+\s+\S+/.test(units[i].partial) ||
        /\b(st|street|ave|avenue|rd|road|blvd|dr|drive|ln|lane|ct|court|way|pl|place|pkwy|suite|ste|apt|unit)\b/i.test(
          units[i].partial
        )
      ) {
        return i;
      }
    }
    return 0;
  }

  if (hint === 'city') {
    if (rawParts[2]?.trim()) {
      const idx = units.findIndex((u) => u.raw === rawParts[2].trim());
      if (idx >= 0) return idx;
    }
    // Otherwise pick the unit that isn't a street number, 2-letter state, or zip code
    for (let i = 0; i < units.length; i++) {
      const p = units[i].partial.trim();
      const looksLikeZip = /\b\d{5}(?:-\d{4})?\b/.test(p);
      const looksLikeState = /^[A-Za-z]{2}$/.test(p);
      const looksLikeStreet = /^\d+\s+\S+/.test(p);
      if (!looksLikeZip && !looksLikeState && !looksLikeStreet) {
        return i;
      }
    }
    if (units.length >= 2) return 1;
  }

  return null;
}

/**
 * 4-step display label fallback for PDF form fields:
 * 1. Trimmed tooltip (/TU) verbatim
 * 2. Trimmed fieldName (/T) verbatim if plain text (no . [ ] { } \)
 * 3. Trimmed mappingName (/TM)
 * 4. Cleaned leaf of fieldName (strip trailing [index]; if numeric, prepend previous segment)
 */
export function getFormFieldDisplayLabel(meta: {
  tooltip?: string;
  fieldName?: string;
  mappingName?: string;
}): string {
  const tooltip = (meta.tooltip || '').trim();
  if (tooltip) return tooltip;

  const fieldName = (meta.fieldName || '').trim();
  if (fieldName && !/[.[\]{}\\]/.test(fieldName)) {
    return fieldName;
  }

  const mappingName = (meta.mappingName || '').trim();
  if (mappingName) return mappingName;

  if (fieldName) {
    const cleanSegment = (seg: string): string =>
      seg
        .trim()
        .replace(/\[[^\]]*\]$/g, '')
        .trim();
    const rawSegments = fieldName
      .split('.')
      .map((s) => s.trim())
      .filter(Boolean);
    if (rawSegments.length > 0) {
      const leaf = cleanSegment(rawSegments[rawSegments.length - 1]);
      if (leaf) {
        if (/^\d+$/.test(leaf) && rawSegments.length >= 2) {
          const prev = cleanSegment(rawSegments[rawSegments.length - 2]);
          if (prev) return `${prev} ${leaf}`;
        }
        return leaf;
      }
    }
    return fieldName;
  }

  return '';
}

/**
 * Ranks visible, non-empty Saved Text entries against a form field's metadata
 * (using the 4-step display label fallback first, then fieldName/mappingName).
 */
export function rankSavedTextForFormField(
  entries: SavedTextEntry[],
  meta: { tooltip?: string; fieldName?: string; mappingName?: string },
  now: Date = new Date()
): RankedFormSavedTextResult {
  const visibleEntries = entries.filter((e) => {
    if (!e.visible) return false;
    const resolved = resolveSavedTextEntryValue(e, now).trim();
    return resolved.length > 0;
  });

  const learnedScores = getLearnedSavedTextScores(meta);

  const primaryHint = getFormFieldDisplayLabel(meta);
  const fallbackHint = [meta.tooltip || '', meta.mappingName || '', meta.fieldName || '']
    .join(' ')
    .trim();
  const rawHint = primaryHint || fallbackHint;
  const combinedHint = `${primaryHint} ${fallbackHint}`
    .toLowerCase()
    .replace(/[_\-./\\]+/g, ' ')
    .trim();

  if ((!rawHint || !combinedHint) && learnedScores.size === 0) {
    return { suggested: [], others: visibleEntries };
  }

  const normalizedPrimary = rawHint
    .toLowerCase()
    .replace(/[_\-./\\]+/g, ' ')
    .trim();

  const hasWord = (text: string, words: string[]): boolean =>
    words.some((w) => {
      const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?:^|\\b)${escaped}(?:\\b|$)`, 'i').test(text) || text.includes(w);
    });

  const isDateIntent = hasWord(normalizedPrimary, [
    'date',
    'dob',
    'birth',
    'signed',
    'exp',
    'effective',
    'today',
  ]);

  const isAddressIntent = hasWord(normalizedPrimary, [
    'address',
    'street',
    'addr',
    'city',
    'town',
    'state',
    'province',
    'zip',
    'postal',
    'country',
  ]);

  let matchedAddressUnitHint: AddressUnitSemanticHint | undefined;
  if (isAddressIntent) {
    if (hasWord(normalizedPrimary, ['zip', 'postal'])) {
      matchedAddressUnitHint = 'zip';
    } else if (hasWord(normalizedPrimary, ['state', 'province'])) {
      matchedAddressUnitHint = 'state';
    } else if (hasWord(normalizedPrimary, ['city', 'town'])) {
      matchedAddressUnitHint = 'city';
    } else if (hasWord(normalizedPrimary, ['street', 'addr', 'address 1', 'address1'])) {
      matchedAddressUnitHint = 'street';
    }
  }

  const isEmailIntent = hasWord(normalizedPrimary, ['email', 'e mail']);
  const isPhoneIntent = hasWord(normalizedPrimary, ['phone', 'tel', 'telephone', 'cell', 'mobile', 'fax']);
  const isContactOrBusinessIntent =
    isEmailIntent ||
    isPhoneIntent ||
    hasWord(normalizedPrimary, [
      'name',
      'first',
      'last',
      'company',
      'business',
      'store',
      'project',
      'license',
      'account',
      'id',
      'title',
    ]);

  const hintWords = normalizedPrimary
    .split(/\s+/)
    .map((w) => w.replace(/[^a-z0-9]/g, ''))
    .filter((w) => w.length >= 3 && !['the', 'and', 'for', 'field', 'form', 'text', 'box'].includes(w));

  const learnedSuggested: SavedTextEntry[] = [];
  const heuristicSuggested: SavedTextEntry[] = [];
  const others: SavedTextEntry[] = [];

  for (const entry of visibleEntries) {
    const learnedScore = learnedScores.get(entry.id) ?? 0;
    if (learnedScore > 0) {
      learnedSuggested.push(entry);
      continue;
    }

    if (!rawHint || !combinedHint) {
      others.push(entry);
      continue;
    }

    const resolved = resolveSavedTextEntryValue(entry, now).trim();
    const resolvedLower = resolved.toLowerCase();
    let isMatch = false;

    if (isDateIntent && entry.kind === 'date') {
      isMatch = true;
    }

    if (isAddressIntent && entry.kind === 'address') {
      isMatch = true;
    }

    if (!isMatch && isEmailIntent && /[^\s@]+@[^\s@]+\.[^\s@]+/.test(resolved)) {
      isMatch = true;
    }

    if (
      !isMatch &&
      isPhoneIntent &&
      entry.kind === 'text' &&
      /(?:\+?\d[\d\s().-]{6,}\d)/.test(resolved)
    ) {
      isMatch = true;
    }

    if (!isMatch && (isContactOrBusinessIntent || hintWords.length > 0)) {
      const entryTokens = splitSavedTextTokens(resolvedLower)
        .filter((t) => t.kind === 'word')
        .map((t) => t.value);
      if (
        hintWords.some(
          (hw) =>
            resolvedLower.includes(hw) ||
            entryTokens.some((tok) => tok === hw || (tok.length >= 3 && hw.includes(tok)))
        )
      ) {
        isMatch = true;
      }
    }

    if (isMatch) {
      heuristicSuggested.push(entry);
    } else {
      others.push(entry);
    }
  }

  learnedSuggested.sort(
    (a, b) => (learnedScores.get(b.id) ?? 0) - (learnedScores.get(a.id) ?? 0)
  );

  return {
    suggested: [...learnedSuggested, ...heuristicSuggested],
    others,
    matchedAddressUnitHint,
  };
}

