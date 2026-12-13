export interface FormFieldBucketMeta {
  tooltip?: string;
  fieldName?: string;
  mappingName?: string;
}

export interface RecordFormAutofillOptions {
  isPassword?: boolean;
  isMultiline?: boolean;
  isCalculated?: boolean;
  formatCategory?: string;
}

interface AutofillEntryRecord {
  value: string;
  count: number;
  lastUsed: number;
}

interface AutofillBucketRecord {
  lastUsed: number;
  entries: AutofillEntryRecord[];
}

type AutofillHistoryStore = Record<string, AutofillBucketRecord>;

interface SavedTextLinkStat {
  count: number;
  lastUsed: number;
}

interface SavedTextLinkBucketRecord {
  lastUsed: number;
  links: Record<string, SavedTextLinkStat>;
}

type SavedTextFieldLinksStore = Record<string, SavedTextLinkBucketRecord>;

const AUTOFILL_HISTORY_STORAGE_KEY = 'hezpdf.formAutofillHistory.v1';
const SAVED_TEXT_LINKS_STORAGE_KEY = 'hezpdf.savedTextFieldLinks.v1';
const MAX_BUCKETS = 200;
const MAX_ENTRIES_PER_BUCKET = 20;
const MS_PER_DAY = 86_400_000;

const IGNORED_BUCKET_NAMES = new Set([
  'text',
  'field',
  'input',
  'box',
  'untitled',
  'form',
  'value',
  'data',
  'line',
  'row',
  'col',
  'column',
  'item',
  'entry',
  'blank',
]);

const SENSITIVE_FIELD_RE =
  /\b(ssn|social\s*security|social|password|passwd|pwd|pin|cvv|cvc|security\s*code|passcode)\b/i;

const NUMERIC_VALUE_ONLY_RE = /^[0-9\s.,$€£¥%+\-()/:]+$/;

const ALLOWED_NUMERIC_BUCKET_INTENT_RE =
  /\b(dob|birth|account|acct|routing|aba|phone|tel|telephone|cell|mobile|fax|zip|postal|license|ein|tin|model|serial|part|vin|policy|member|group|npi|code|id)\b/i;

function normalizeBucketSource(raw?: string): string | null {
  if (!raw) return null;
  let s = raw.trim().toLowerCase();
  if (!s) return null;

  // Strip bracketed indices like [0], [12]
  s = s.replace(/\[\s*\d+\s*\]/g, ' ');
  // Replace path/separator punctuation with spaces
  s = s.replace(/[_./\\-]+/g, ' ');
  // Strip generic structural numbering like "page 1", "row 2", "item 3" (and "page1", "item #3")
  s = s.replace(/\b(?:page|row|item)\s*#?\s*\d+\b/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();

  // Strip trailing #3, space+digits, or attached trailing digits repeatedly
  let prev = '';
  while (s !== prev) {
    prev = s;
    s = s.replace(/(?:#\s*\d+|\s+\d+|\d+)\s*$/g, '').trim();
    s = s.replace(/^\s*(?:#\s*\d+|\d+\s+)/g, '').trim();
  }

  s = s.replace(/#/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s || s.length <= 1 || /^\d+$/.test(s)) return null;

  if (IGNORED_BUCKET_NAMES.has(s)) return null;
  const words = s.split(' ').filter(Boolean);
  if (words.length === 0 || words.every((w) => IGNORED_BUCKET_NAMES.has(w) || /^\d+$/.test(w))) {
    return null;
  }

  return s;
}

/**
 * Extracts normalized, deduplicated field buckets in priority order:
 * tooltip first, then mappingName, then fieldName.
 */
export function extractFormFieldBuckets(meta: FormFieldBucketMeta): string[] {
  const sources = [meta.tooltip, meta.mappingName, meta.fieldName];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const src of sources) {
    const normalized = normalizeBucketSource(src);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

/**
 * Detects sensitive fields (SSN, passwords, PINs, CVVs) while explicitly allowing
 * DOB, birth, account, and routing fields.
 */
export function isSensitiveFormField(meta: FormFieldBucketMeta): boolean {
  const sources = [meta.tooltip, meta.mappingName, meta.fieldName];
  for (const raw of sources) {
    if (!raw) continue;
    const spaced = raw.replace(/[_./\\-]+/g, ' ');
    if (SENSITIVE_FIELD_RE.test(raw) || SENSITIVE_FIELD_RE.test(spaced)) {
      return true;
    }
  }
  return false;
}

function computeFrecencyScore(count: number, lastUsed: number, nowMs: number): number {
  const ageDays = Math.max(0, (nowMs - lastUsed) / MS_PER_DAY);
  return (count * 10) / (1 + ageDays * 0.05);
}

function loadAutofillHistoryStore(): AutofillHistoryStore {
  try {
    const raw = localStorage.getItem(AUTOFILL_HISTORY_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as AutofillHistoryStore;
  } catch {
    return {};
  }
}

function saveAutofillHistoryStore(store: AutofillHistoryStore): void {
  try {
    const keys = Object.keys(store);
    if (keys.length > MAX_BUCKETS) {
      keys.sort((a, b) => (store[b]?.lastUsed ?? 0) - (store[a]?.lastUsed ?? 0));
      for (const staleKey of keys.slice(MAX_BUCKETS)) {
        delete store[staleKey];
      }
    }
    localStorage.setItem(AUTOFILL_HISTORY_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

function loadSavedTextLinksStore(): SavedTextFieldLinksStore {
  try {
    const raw = localStorage.getItem(SAVED_TEXT_LINKS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as SavedTextFieldLinksStore;
  } catch {
    return {};
  }
}

function saveSavedTextLinksStore(store: SavedTextFieldLinksStore): void {
  try {
    const keys = Object.keys(store);
    if (keys.length > MAX_BUCKETS) {
      keys.sort((a, b) => (store[b]?.lastUsed ?? 0) - (store[a]?.lastUsed ?? 0));
      for (const staleKey of keys.slice(MAX_BUCKETS)) {
        delete store[staleKey];
      }
    }
    localStorage.setItem(SAVED_TEXT_LINKS_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

export function recordFormAutofillValue(
  meta: FormFieldBucketMeta,
  value: string,
  opts?: RecordFormAutofillOptions
): void {
  if (opts?.isPassword || opts?.isMultiline || opts?.isCalculated) return;
  const cat = opts?.formatCategory?.toLowerCase();
  if (cat === 'number' || cat === 'percent' || cat === 'date' || cat === 'ssn') return;
  if (isSensitiveFormField(meta)) return;

  const trimmed = value.trim();
  if (trimmed.length < 2 || trimmed.length > 100) return;

  const buckets = extractFormFieldBuckets(meta);
  if (buckets.length === 0) return;

  if (NUMERIC_VALUE_ONLY_RE.test(trimmed)) {
    const hasAllowedNumericBucket = buckets.some((b) =>
      ALLOWED_NUMERIC_BUCKET_INTENT_RE.test(b)
    );
    if (!hasAllowedNumericBucket) return;
  }

  const now = Date.now();
  const trimmedLower = trimmed.toLowerCase();
  const store = loadAutofillHistoryStore();

  for (const bucket of buckets) {
    const existingBucket = store[bucket];
    const entries: AutofillEntryRecord[] = Array.isArray(existingBucket?.entries)
      ? [...existingBucket.entries]
      : [];

    const existingIdx = entries.findIndex(
      (e) => typeof e?.value === 'string' && e.value.trim().toLowerCase() === trimmedLower
    );

    if (existingIdx >= 0) {
      const prev = entries[existingIdx];
      entries[existingIdx] = {
        value: trimmed,
        count: (typeof prev.count === 'number' ? prev.count : 0) + 1,
        lastUsed: now,
      };
    } else {
      entries.push({
        value: trimmed,
        count: 1,
        lastUsed: now,
      });
    }

    if (entries.length > MAX_ENTRIES_PER_BUCKET) {
      entries.sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0));
      entries.length = MAX_ENTRIES_PER_BUCKET;
    }

    store[bucket] = {
      lastUsed: now,
      entries,
    };
  }

  saveAutofillHistoryStore(store);
}

export function getFormAutofillSuggestions(
  meta: FormFieldBucketMeta,
  filterQuery?: string,
  maxItems = 8
): string[] {
  if (isSensitiveFormField(meta)) return [];
  const buckets = extractFormFieldBuckets(meta);
  if (buckets.length === 0) return [];

  const store = loadAutofillHistoryStore();
  const now = Date.now();
  const seenLower = new Set<string>();
  const ordered: string[] = [];

  for (const bucket of buckets) {
    const record = store[bucket];
    if (!record || !Array.isArray(record.entries) || record.entries.length === 0) continue;

    const rankedEntries = [...record.entries]
      .filter((e) => e && typeof e.value === 'string' && e.value.trim().length > 0)
      .sort(
        (a, b) =>
          computeFrecencyScore(b.count ?? 1, b.lastUsed ?? 0, now) -
          computeFrecencyScore(a.count ?? 1, a.lastUsed ?? 0, now)
      );

    for (const entry of rankedEntries) {
      const val = entry.value.trim();
      const lower = val.toLowerCase();
      if (seenLower.has(lower)) continue;
      seenLower.add(lower);
      ordered.push(val);
    }
  }

  const query = (filterQuery || '').trim().toLowerCase();
  if (!query) {
    return ordered.slice(0, maxItems);
  }

  const prefixMatches: string[] = [];
  const substringMatches: string[] = [];
  for (const val of ordered) {
    const lower = val.toLowerCase();
    if (lower.startsWith(query)) {
      prefixMatches.push(val);
    } else if (lower.includes(query)) {
      substringMatches.push(val);
    }
  }

  return [...prefixMatches, ...substringMatches].slice(0, maxItems);
}

export function removeFormAutofillSuggestion(
  meta: FormFieldBucketMeta,
  value: string
): void {
  const targetLower = value.trim().toLowerCase();
  if (!targetLower) return;
  const buckets = extractFormFieldBuckets(meta);
  if (buckets.length === 0) return;

  const store = loadAutofillHistoryStore();
  let changed = false;

  for (const bucket of buckets) {
    const record = store[bucket];
    if (!record || !Array.isArray(record.entries)) continue;
    const filtered = record.entries.filter(
      (e) => typeof e?.value === 'string' && e.value.trim().toLowerCase() !== targetLower
    );
    if (filtered.length !== record.entries.length) {
      changed = true;
      if (filtered.length === 0) {
        delete store[bucket];
      } else {
        store[bucket] = {
          ...record,
          entries: filtered,
        };
      }
    }
  }

  if (changed) {
    saveAutofillHistoryStore(store);
  }
}

export function clearFormAutofillHistory(): void {
  try {
    localStorage.removeItem(AUTOFILL_HISTORY_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function recordSavedTextFieldLink(
  meta: FormFieldBucketMeta,
  entryId: string
): void {
  if (!entryId || isSensitiveFormField(meta)) return;
  const buckets = extractFormFieldBuckets(meta);
  if (buckets.length === 0) return;

  const now = Date.now();
  const store = loadSavedTextLinksStore();

  for (const bucket of buckets) {
    const existing = store[bucket];
    const links: Record<string, SavedTextLinkStat> =
      existing && existing.links && typeof existing.links === 'object'
        ? { ...existing.links }
        : {};
    const prevStat = links[entryId];
    links[entryId] = {
      count: (typeof prevStat?.count === 'number' ? prevStat.count : 0) + 1,
      lastUsed: now,
    };
    store[bucket] = {
      lastUsed: now,
      links,
    };
  }

  saveSavedTextLinksStore(store);
}

export function getLearnedSavedTextScores(
  meta: FormFieldBucketMeta
): Map<string, number> {
  const scores = new Map<string, number>();
  if (isSensitiveFormField(meta)) return scores;

  const tooltipBucket = normalizeBucketSource(meta.tooltip);
  const mappingBucket = normalizeBucketSource(meta.mappingName);
  const fieldBucket = normalizeBucketSource(meta.fieldName);

  const weightedBuckets: Array<{ bucket: string; weight: number }> = [];
  const seen = new Set<string>();
  const addWeighted = (bucket: string | null, weight: number) => {
    if (!bucket || seen.has(bucket)) return;
    seen.add(bucket);
    weightedBuckets.push({ bucket, weight });
  };
  addWeighted(tooltipBucket, 3);
  addWeighted(mappingBucket, 1.5);
  addWeighted(fieldBucket, 1);

  if (weightedBuckets.length === 0) return scores;

  const store = loadSavedTextLinksStore();
  const now = Date.now();

  for (const { bucket, weight } of weightedBuckets) {
    const record = store[bucket];
    if (!record || !record.links || typeof record.links !== 'object') continue;
    for (const [entryId, stat] of Object.entries(record.links)) {
      if (!stat || typeof stat.count !== 'number' || stat.count <= 0) continue;
      const frecency = computeFrecencyScore(stat.count, stat.lastUsed ?? 0, now);
      const weightedScore = frecency * weight;
      scores.set(entryId, (scores.get(entryId) ?? 0) + weightedScore);
    }
  }

  return scores;
}
