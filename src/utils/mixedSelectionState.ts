export const MIXED_SWATCH_GRADIENT =
  'linear-gradient(135deg, #EF4444 0%, #F59E0B 35%, #3B82F6 70%, #8B5CF6 100%)';

/**
 * Deduplicates a list of labels while preserving order, joins with ", ",
 * and appends ", +N more" only when distinct values exceed maxShown.
 */
export function formatMixedListTooltip(values: readonly string[], maxShown = 10): string {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const val = String(raw ?? '').trim();
    if (!val || seen.has(val)) continue;
    seen.add(val);
    unique.push(val);
  }
  if (unique.length <= maxShown) return unique.join(', ');
  return `${unique.slice(0, maxShown).join(', ')}, +${unique.length - maxShown} more`;
}

export interface SummarizedValues<V> {
  applicableCount: number;
  isNotApplicable: boolean;
  isMixed: boolean;
  value: V | undefined;
  uniqueValues: V[];
  uniqueLabels: string[];
  tooltipList: string;
}

export function summarizeValues<T, V>(
  items: readonly T[],
  getter: (item: T) => V,
  opts?: {
    normalizeKey?: (v: V) => string;
    formatLabel?: (v: V) => string;
    sort?: (a: V, b: V) => number;
  }
): SummarizedValues<V> {
  const applicableCount = items.length;
  if (applicableCount === 0) {
    return {
      applicableCount: 0,
      isNotApplicable: true,
      isMixed: false,
      value: undefined,
      uniqueValues: [],
      uniqueLabels: [],
      tooltipList: '',
    };
  }

  const normalizeKey =
    opts?.normalizeKey ??
    ((v: V) => (v === null || v === undefined ? '' : String(v)));
  const formatLabel =
    opts?.formatLabel ??
    ((v: V) => (v === null || v === undefined ? '' : String(v)));

  const byKey = new Map<string, V>();
  for (const item of items) {
    const v = getter(item);
    const key = normalizeKey(v);
    if (!byKey.has(key)) {
      byKey.set(key, v);
    }
  }

  const uniqueValues = Array.from(byKey.values());
  if (opts?.sort && uniqueValues.length > 1) {
    uniqueValues.sort(opts.sort);
  }

  const uniqueLabels = uniqueValues.map((v) => formatLabel(v));
  const isMixed = uniqueValues.length > 1;
  return {
    applicableCount,
    isNotApplicable: false,
    isMixed,
    value: isMixed ? undefined : uniqueValues[0],
    uniqueValues,
    uniqueLabels,
    tooltipList: formatMixedListTooltip(uniqueLabels),
  };
}

export interface SummarizedToggle {
  applicableCount: number;
  isNotApplicable: boolean;
  allOn: boolean;
  someOn: boolean;
  isMixed: boolean;
  onCount: number;
  totalCount: number;
}

export function summarizeToggle<T>(
  items: readonly T[],
  getter: (item: T) => boolean
): SummarizedToggle {
  const totalCount = items.length;
  if (totalCount === 0) {
    return {
      applicableCount: 0,
      isNotApplicable: true,
      allOn: false,
      someOn: false,
      isMixed: false,
      onCount: 0,
      totalCount: 0,
    };
  }
  let onCount = 0;
  for (const item of items) {
    if (getter(item)) onCount += 1;
  }
  const allOn = onCount === totalCount;
  const someOn = onCount > 0;
  return {
    applicableCount: totalCount,
    isNotApplicable: false,
    allOn,
    someOn,
    isMixed: someOn && !allOn,
    onCount,
    totalCount,
  };
}
