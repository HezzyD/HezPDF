import { PDFFont } from 'pdf-lib';
import {
  AnnotationStyle,
  PdfAnnotation,
  RichTextRun,
  TextCaseMode,
} from '../types/pdf';

export const INLINE_STYLE_KEYS: Array<keyof AnnotationStyle> = [
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'underline',
  'strikethrough',
  'textScript',
  'charScaleX',
  'letterSpacing',
  'wordSpacing',
  'textColor',
  'textOpacity',
  'textHighlightColor',
];

const INLINE_STYLE_KEY_SET = new Set<keyof AnnotationStyle>(INLINE_STYLE_KEYS);

export function splitStylePatchByScope(patch: Partial<AnnotationStyle>): {
  inlinePatch: Partial<AnnotationStyle>;
  boxPatch: Partial<AnnotationStyle>;
} {
  const inlinePatch: Partial<AnnotationStyle> = {};
  const boxPatch: Partial<AnnotationStyle> = {};
  (Object.keys(patch) as Array<keyof AnnotationStyle>).forEach((k) => {
    const val = patch[k];
    if (val === undefined) return;
    if (INLINE_STYLE_KEY_SET.has(k)) {
      (inlinePatch as Record<string, unknown>)[k] = val;
    } else {
      (boxPatch as Record<string, unknown>)[k] = val;
    }
  });
  return { inlinePatch, boxPatch };
}

const INLINE_STYLE_DEFAULTS: Partial<AnnotationStyle> = {
  fontFamily: 'Helvetica',
  fontSize: 12,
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
};

let lastRibbonInteractionAt = 0;

export function markRibbonPointerInteraction(): void {
  lastRibbonInteractionAt = Date.now();
}

export function wasRecentRibbonInteraction(withinMs = 600): boolean {
  return Date.now() - lastRibbonInteractionAt <= withinMs;
}

function cleanStyleOverride(
  style: Partial<AnnotationStyle> | undefined,
  baseStyle: AnnotationStyle
): Partial<AnnotationStyle> | undefined {
  if (!style) return undefined;
  const cleaned: Partial<AnnotationStyle> = {};
  let count = 0;
  for (const k of INLINE_STYLE_KEYS) {
    const val = style[k];
    const baseVal = baseStyle[k] !== undefined ? baseStyle[k] : INLINE_STYLE_DEFAULTS[k];
    if (val !== undefined && val !== baseVal) {
      (cleaned as Record<string, unknown>)[k] = val;
      count++;
    }
  }
  return count > 0 ? cleaned : undefined;
}

function stylesEqual(
  a: Partial<AnnotationStyle> | undefined,
  b: Partial<AnnotationStyle> | undefined
): boolean {
  for (const k of INLINE_STYLE_KEYS) {
    if ((a?.[k] ?? undefined) !== (b?.[k] ?? undefined)) return false;
  }
  return true;
}

export function normalizeRuns(
  runs: RichTextRun[],
  baseStyle?: AnnotationStyle
): RichTextRun[] {
  const out: RichTextRun[] = [];
  for (const run of runs) {
    if (!run.text) continue;
    const cleaned = baseStyle ? cleanStyleOverride(run.style, baseStyle) : run.style;
    const prev = out[out.length - 1];
    if (prev && stylesEqual(prev.style, cleaned)) {
      prev.text += run.text;
    } else {
      out.push(cleaned ? { text: run.text, style: cleaned } : { text: run.text });
    }
  }
  return out;
}

export function getAnnotationRuns(annot: PdfAnnotation): RichTextRun[] {
  const rawText = annot.text || '';
  if (annot.runs && annot.runs.length > 0) {
    const joined = annot.runs.map((r) => r.text).join('');
    if (joined === rawText) {
      const normalized = normalizeRuns(annot.runs, annot.style);
      if (normalized.length > 0) return normalized;
    }
  }
  return rawText ? [{ text: rawText }] : [];
}

export function runsToPlainText(runs: RichTextRun[]): string {
  return runs.map((r) => r.text).join('');
}

export function applyStylePatchToRuns(
  runs: RichTextRun[],
  baseStyle: AnnotationStyle,
  start: number,
  end: number,
  patch: Partial<AnnotationStyle>
): { runs: RichTextRun[]; text: string } {
  const totalLen = runs.reduce((acc, r) => acc + r.text.length, 0);
  const lo = Math.max(0, Math.min(totalLen, Math.min(start, end)));
  const hi = Math.max(0, Math.min(totalLen, Math.max(start, end)));

  if (lo >= hi) {
    return { runs: normalizeRuns(runs, baseStyle), text: runsToPlainText(runs) };
  }

  const nextRuns: RichTextRun[] = [];
  let cursor = 0;

  for (const run of runs) {
    const rStart = cursor;
    const rEnd = cursor + run.text.length;
    cursor = rEnd;

    if (rEnd <= lo || rStart >= hi) {
      nextRuns.push({ text: run.text, style: run.style ? { ...run.style } : undefined });
      continue;
    }

    const prefixLen = Math.max(0, lo - rStart);
    const suffixLen = Math.max(0, rEnd - hi);
    const midStart = prefixLen;
    const midEnd = run.text.length - suffixLen;

    if (prefixLen > 0) {
      nextRuns.push({
        text: run.text.slice(0, prefixLen),
        style: run.style ? { ...run.style } : undefined,
      });
    }
    if (midEnd > midStart) {
      const mergedStyle: Partial<AnnotationStyle> = {
        ...(run.style || {}),
        ...patch,
      };
      nextRuns.push({
        text: run.text.slice(midStart, midEnd),
        style: mergedStyle,
      });
    }
    if (suffixLen > 0) {
      nextRuns.push({
        text: run.text.slice(midEnd),
        style: run.style ? { ...run.style } : undefined,
      });
    }
  }

  const normalized = normalizeRuns(nextRuns, baseStyle);
  return {
    runs: normalized,
    text: runsToPlainText(normalized),
  };
}

export interface ExtractedRangeStyle {
  style: AnnotationStyle;
  mixedKeys: Array<keyof AnnotationStyle>;
  resolvedRunStyles: AnnotationStyle[];
}

function collectResolvedRunStylesFromRuns(
  runs: RichTextRun[],
  baseStyle: AnnotationStyle,
  range?: { start: number; end: number } | null
): AnnotationStyle[] {
  if (runs.length === 0) {
    return [{ ...baseStyle }];
  }

  const totalLen = runs.reduce((acc, r) => acc + r.text.length, 0);
  if (totalLen === 0) {
    return [{ ...baseStyle }];
  }

  if (range) {
    let lo = Math.max(0, Math.min(totalLen, Math.min(range.start, range.end)));
    let hi = Math.max(0, Math.min(totalLen, Math.max(range.start, range.end)));

    // For collapsed caret, inspect the character immediately before the caret
    // (or immediately after when at index 0 or right after a newline at the start of a line).
    if (lo === hi) {
      if (lo > 0) {
        const fullText = runsToPlainText(runs);
        if (fullText[lo - 1] === '\n' && hi < totalLen && fullText[hi] !== '\n') {
          hi = Math.min(totalLen, hi + 1);
        } else {
          lo = lo - 1;
        }
      } else {
        hi = Math.min(totalLen, 1);
      }
    }

    const visibleResolved: AnnotationStyle[] = [];
    const allResolved: AnnotationStyle[] = [];
    let cursor = 0;
    for (const run of runs) {
      const rStart = cursor;
      const rEnd = cursor + run.text.length;
      cursor = rEnd;
      // Strict half-open [lo, hi) overlap check: runs ending at lo or starting at hi are excluded.
      if (rEnd <= lo || rStart >= hi) continue;
      const sliceStart = Math.max(0, lo - rStart);
      const sliceEnd = Math.min(run.text.length, hi - rStart);
      if (sliceEnd <= sliceStart) continue;
      const sliceText = run.text.slice(sliceStart, sliceEnd);
      const resolved: AnnotationStyle = {
        ...baseStyle,
        ...(run.style || {}),
      };
      allResolved.push(resolved);
      if (sliceText.replace(/[\r\n]/g, '').length > 0) {
        visibleResolved.push(resolved);
      }
    }
    if (visibleResolved.length > 0) return visibleResolved;
    return allResolved.length > 0 ? allResolved : [{ ...baseStyle }];
  }

  const visibleResolved: AnnotationStyle[] = [];
  const allResolved: AnnotationStyle[] = [];
  for (const run of runs) {
    if (!run.text.length) continue;
    const resolved: AnnotationStyle = {
      ...baseStyle,
      ...(run.style || {}),
    };
    allResolved.push(resolved);
    if (run.text.replace(/[\r\n]/g, '').length > 0) {
      visibleResolved.push(resolved);
    }
  }
  if (visibleResolved.length > 0) return visibleResolved;
  return allResolved.length > 0 ? allResolved : [{ ...baseStyle }];
}

export function collectResolvedRunStyles(
  annot: PdfAnnotation,
  range?: { start: number; end: number } | null
): AnnotationStyle[] {
  return collectResolvedRunStylesFromRuns(getAnnotationRuns(annot), annot.style, range);
}

function normalizeInlineStyleForComparison(
  key: keyof AnnotationStyle,
  val: unknown
): unknown {
  if (key === 'textColor') {
    return String(val || '#0F172A').trim().toUpperCase();
  }
  if (key === 'textHighlightColor') {
    const s = String(val || '').trim();
    if (!s || s.toLowerCase() === 'transparent' || s.toLowerCase() === 'none') {
      return 'transparent';
    }
    return s.toUpperCase();
  }
  if (key === 'fontFamily') {
    const raw = String(val || 'Helvetica').trim();
    const first = (raw.split(',')[0] || raw)
      .replace(/^["']+|["']+$/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    if (first === 'helvetica' || first === 'arial' || first === 'sans-serif') {
      return 'helvetica';
    }
    if (first === 'times' || first === 'times new roman' || first === 'serif') {
      return 'times';
    }
    if (first === 'courier' || first === 'courier new' || first === 'monospace') {
      return 'courier';
    }
    return first || 'helvetica';
  }
  if (key === 'fontSize') {
    const n = Number(val);
    return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 12;
  }
  if (key === 'charScaleX') {
    const n = Number(val ?? 100);
    return Number.isFinite(n) ? Math.round(Math.max(50, Math.min(200, n)) * 100) / 100 : 100;
  }
  if (key === 'letterSpacing' || key === 'wordSpacing') {
    const n = Number(val ?? 0);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  }
  if (key === 'underline' || key === 'strikethrough') {
    return Boolean(val);
  }
  return val;
}

export function extractRangeStyleWithMeta(
  runs: RichTextRun[],
  baseStyle: AnnotationStyle,
  start: number,
  end: number
): ExtractedRangeStyle {
  const totalLen = runs.reduce((acc, r) => acc + r.text.length, 0);
  if (totalLen === 0 || runs.length === 0) {
    return { style: { ...baseStyle }, mixedKeys: [], resolvedRunStyles: [{ ...baseStyle }] };
  }

  const resolvedRunStyles = collectResolvedRunStylesFromRuns(runs, baseStyle, { start, end });
  const firstResolved: AnnotationStyle = { ...resolvedRunStyles[0] };
  const mixedSet = new Set<keyof AnnotationStyle>();

  for (let i = 1; i < resolvedRunStyles.length; i++) {
    const resolved = resolvedRunStyles[i];
    for (const k of INLINE_STYLE_KEYS) {
      const aRaw = firstResolved[k] !== undefined ? firstResolved[k] : INLINE_STYLE_DEFAULTS[k];
      const bRaw = resolved[k] !== undefined ? resolved[k] : INLINE_STYLE_DEFAULTS[k];
      const aVal = normalizeInlineStyleForComparison(k, aRaw);
      const bVal = normalizeInlineStyleForComparison(k, bRaw);
      if (aVal !== bVal) {
        mixedSet.add(k);
      }
    }
  }
  if (mixedSet.has('fontWeight')) firstResolved.fontWeight = 'normal';
  if (mixedSet.has('fontStyle')) firstResolved.fontStyle = 'normal';
  if (mixedSet.has('underline')) firstResolved.underline = false;
  if (mixedSet.has('strikethrough')) firstResolved.strikethrough = false;
  if (mixedSet.has('textScript')) firstResolved.textScript = 'normal';

  return {
    style: firstResolved,
    mixedKeys: Array.from(mixedSet),
    resolvedRunStyles,
  };
}

export function extractRangeStyle(
  runs: RichTextRun[],
  baseStyle: AnnotationStyle,
  start: number,
  end: number
): AnnotationStyle {
  return extractRangeStyleWithMeta(runs, baseStyle, start, end).style;
}

export function scaleRunsFontSize(
  runs: RichTextRun[] | undefined,
  baseStyle: AnnotationStyle,
  factor: number,
  minPt = 4
): RichTextRun[] | undefined {
  if (!runs || runs.length === 0 || !Number.isFinite(factor) || factor <= 0) return runs;
  let hasOverride = false;
  const next = runs.map((r) => {
    if (r.style?.fontSize !== undefined) {
      hasOverride = true;
      return {
        ...r,
        style: {
          ...r.style,
          fontSize: Math.max(minPt, Math.round(r.style.fontSize * factor * 4) / 4),
        },
      };
    }
    return r;
  });
  return hasOverride ? normalizeRuns(next, baseStyle) : runs;
}

export function spliceTextIntoRuns(
  annot: PdfAnnotation,
  start: number,
  end: number,
  inserted: string
): { text: string; runs?: RichTextRun[] } {
  const prevText = annot.text || '';
  const runs = getAnnotationRuns(annot);
  const lo = Math.max(0, Math.min(prevText.length, Math.min(start, end)));
  const hi = Math.max(0, Math.min(prevText.length, Math.max(start, end)));

  if (!annot.runs || annot.runs.length === 0) {
    const nextText = prevText.slice(0, lo) + inserted + prevText.slice(hi);
    return { text: nextText };
  }

  // Inherit style from character immediately preceding insertion (or at insertion if lo === 0)
  const sampleIdx = lo > 0 ? lo - 1 : 0;
  let inheritStyle: Partial<AnnotationStyle> | undefined;
  let c = 0;
  for (const r of runs) {
    const rEnd = c + r.text.length;
    if (sampleIdx >= c && sampleIdx < rEnd) {
      inheritStyle = r.style ? { ...r.style } : undefined;
      break;
    }
    c = rEnd;
  }

  const nextRuns: RichTextRun[] = [];
  let cursor = 0;
  let insertedDone = false;

  for (const r of runs) {
    const rStart = cursor;
    const rEnd = cursor + r.text.length;
    cursor = rEnd;

    if (rEnd < lo || (rStart > hi && insertedDone)) {
      nextRuns.push(r);
      continue;
    }

    const before = lo > rStart ? r.text.slice(0, Math.min(r.text.length, lo - rStart)) : '';
    const after = hi < rEnd ? r.text.slice(Math.max(0, hi - rStart)) : '';

    if (before) {
      nextRuns.push({ text: before, style: r.style });
    }
    if (!insertedDone && lo >= rStart && lo <= rEnd) {
      if (inserted) {
        nextRuns.push({ text: inserted, style: inheritStyle });
      }
      insertedDone = true;
    }
    if (after) {
      nextRuns.push({ text: after, style: r.style });
    }
  }

  if (!insertedDone && inserted) {
    nextRuns.push({ text: inserted, style: inheritStyle });
  }

  const normalized = normalizeRuns(nextRuns, annot.style);
  const nextText = runsToPlainText(normalized);
  const hasStyledRuns = normalized.some((r) => Boolean(r.style && Object.keys(r.style).length > 0));
  return hasStyledRuns ? { text: nextText, runs: normalized } : { text: nextText, runs: undefined };
}

/**
 * Updates annotation runs proportionally when plain text changes cleanly (preserves per-run formatting
 * for untouched prefixes/suffixes when editing inline).
 */
export function updateRunsFromPlainTextDiff(
  annot: PdfAnnotation,
  nextPlainText: string
): { text: string; runs?: RichTextRun[] } {
  const prevPlain = annot.text || '';
  if (!annot.runs || annot.runs.length === 0) {
    return { text: nextPlainText };
  }
  if (prevPlain === nextPlainText) {
    return { text: prevPlain, runs: annot.runs };
  }

  let prefix = 0;
  const minLen = Math.min(prevPlain.length, nextPlainText.length);
  while (prefix < minLen && prevPlain[prefix] === nextPlainText[prefix]) {
    prefix++;
  }

  let prevTail = prevPlain.length;
  let nextTail = nextPlainText.length;
  while (
    prevTail > prefix &&
    nextTail > prefix &&
    prevPlain[prevTail - 1] === nextPlainText[nextTail - 1]
  ) {
    prevTail--;
    nextTail--;
  }

  const inserted = nextPlainText.slice(prefix, nextTail);
  return spliceTextIntoRuns(annot, prefix, prevTail, inserted);
}

export function applyTextCaseToRuns(
  annot: PdfAnnotation,
  mode: TextCaseMode,
  transformStr: (s: string, m: TextCaseMode) => string,
  selStart?: number,
  selEnd?: number
): { text: string; runs?: RichTextRun[] } {
  const prevText = annot.text || '';
  if (!prevText) return { text: prevText, runs: annot.runs };

  const hasRange =
    typeof selStart === 'number' &&
    typeof selEnd === 'number' &&
    Math.abs(selEnd - selStart) > 0;

  if (!hasRange) {
    const nextText = transformStr(prevText, mode);
    if (!annot.runs || annot.runs.length === 0) {
      return { text: nextText };
    }
    let offset = 0;
    const nextRuns = annot.runs.map((r) => {
      const len = r.text.length;
      const chunk = nextText.slice(offset, offset + len);
      offset += len;
      return { ...r, text: chunk.length === len ? chunk : transformStr(r.text, mode) };
    });
    return { text: runsToPlainText(nextRuns), runs: normalizeRuns(nextRuns, annot.style) };
  }

  const lo = Math.max(0, Math.min(prevText.length, Math.min(selStart!, selEnd!)));
  const hi = Math.max(0, Math.min(prevText.length, Math.max(selStart!, selEnd!)));
  const replaced = transformStr(prevText.slice(lo, hi), mode);
  if (!annot.runs || annot.runs.length === 0) {
    return { text: prevText.slice(0, lo) + replaced + prevText.slice(hi) };
  }

  const nextRuns: RichTextRun[] = [];
  let cursor = 0;
  for (const r of annot.runs) {
    const rStart = cursor;
    const rEnd = cursor + r.text.length;
    cursor = rEnd;
    if (rEnd <= lo || rStart >= hi) {
      nextRuns.push(r);
      continue;
    }
    const pLen = Math.max(0, lo - rStart);
    const sLen = Math.max(0, rEnd - hi);
    const mStart = pLen;
    const mEnd = r.text.length - sLen;
    if (pLen > 0) nextRuns.push({ ...r, text: r.text.slice(0, pLen) });
    if (mEnd > mStart) {
      nextRuns.push({
        ...r,
        text: replaced.slice(Math.max(0, rStart + mStart - lo), Math.max(0, rStart + mEnd - lo)),
      });
    }
    if (sLen > 0) nextRuns.push({ ...r, text: r.text.slice(mEnd) });
  }
  const normalized = normalizeRuns(nextRuns, annot.style);
  const nextText = runsToPlainText(normalized);
  const hasStyledRuns = normalized.some((r) => Boolean(r.style && Object.keys(r.style).length > 0));
  return { text: nextText, runs: hasStyledRuns ? normalized : undefined };
}

export function toggleListFormattingOnRuns(
  annot: PdfAnnotation,
  targetType: 'none' | 'bullet' | 'number'
): { text: string; runs?: RichTextRun[] } {
  const runs = getAnnotationRuns(annot);
  const lines = splitRunsIntoLines(runs.length > 0 ? runs : [{ text: annot.text || '' }]);
  const nextRuns: RichTextRun[] = [];

  const stripLinePrefix = (lineRuns: RichTextRun[]): RichTextRun[] => {
    const lineText = lineRuns.map((r) => r.text).join('');
    const match = lineText.match(/^\s*(?:•|-|\*|\d+[.)])\s+/);
    if (!match) return lineRuns;
    let toRemove = match[0].length;
    const out: RichTextRun[] = [];
    for (const r of lineRuns) {
      if (toRemove <= 0) {
        out.push(r);
        continue;
      }
      if (r.text.length <= toRemove) {
        toRemove -= r.text.length;
      } else {
        out.push({
          text: r.text.slice(toRemove),
          style: r.style ? { ...r.style } : undefined,
        });
        toRemove = 0;
      }
    }
    return out;
  };

  lines.forEach((lineRuns, idx) => {
    if (idx > 0) {
      const nlStyle = lineRuns[0]?.style
        ? { ...lineRuns[0].style }
        : lines[idx - 1]?.[lines[idx - 1].length - 1]?.style
        ? { ...lines[idx - 1][lines[idx - 1].length - 1].style }
        : undefined;
      nextRuns.push({ text: '\n', style: nlStyle });
    }
    const stripped = stripLinePrefix(lineRuns);
    const prefix =
      targetType === 'bullet' ? '• ' : targetType === 'number' ? `${idx + 1}. ` : '';
    if (prefix) {
      const prefixStyle = stripped[0]?.style
        ? { ...stripped[0].style }
        : lineRuns[0]?.style
        ? { ...lineRuns[0].style }
        : undefined;
      nextRuns.push({ text: prefix, style: prefixStyle });
    }
    for (const r of stripped) {
      if (r.text) {
        nextRuns.push(r.style ? { text: r.text, style: { ...r.style } } : { text: r.text });
      }
    }
  });

  const normalized = normalizeRuns(nextRuns, annot.style);
  const nextText = runsToPlainText(normalized);
  const hasStyledRuns = normalized.some((r) => Boolean(r.style && Object.keys(r.style).length > 0));
  return {
    text: nextText,
    runs: hasStyledRuns ? normalized : undefined,
  };
}

/**
 * Expands tab characters ('\t') cleanly to spaces based on column tab-stops (default 4 chars).
 */
export function expandTabsInString(input: string, tabSize = 4): string {
  if (!input || !input.includes('\t')) return input;
  const lines = input.split('\n');
  return lines
    .map((line) => {
      if (!line.includes('\t')) return line;
      let col = 0;
      let out = '';
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '\t') {
          const spaces = tabSize - (col % tabSize) || tabSize;
          out += ' '.repeat(spaces);
          col += spaces;
        } else {
          out += ch;
          col += 1;
        }
      }
      return out;
    })
    .join('\n');
}

/**
 * Computes the next tab-stop X coordinate strictly to the right of `currentX`,
 * matching CSS `tab-size: 4` relative to `baseX`.
 */
export function computeNextTabX(
  baseX: number,
  currentX: number,
  tabStopWidth: number
): number {
  const safeTab = Math.max(1, tabStopWidth);
  const relX = Math.max(0, currentX - baseX);
  return baseX + (Math.floor(relX / safeTab + 0.01) + 1) * safeTab;
}

/**
 * Measures a single line (no '\n') with coordinate-based tab stops using a chunk measurer
 * so tabs never get approximated as fixed spaces.
 */
export function measureSingleLineWithTabs(
  line: string,
  tabStopWidth: number,
  measureChunk: (chunk: string) => number
): number {
  if (!line) return 0;
  if (!line.includes('\t')) return measureChunk(line);
  const parts = line.split(/(\t)/g);
  let relX = 0;
  for (const part of parts) {
    if (!part) continue;
    if (part === '\t') {
      relX = computeNextTabX(0, relX, tabStopWidth);
    } else {
      relX += measureChunk(part);
    }
  }
  return relX;
}

const TYPOGRAPHIC_NORMALIZATIONS: Record<string, string> = {
  '\u201C': '"', // left double quote “
  '\u201D': '"', // right double quote ”
  '\u201E': '"', // double low-9 quote „
  '\u2018': "'", // left single quote ‘
  '\u2019': "'", // right single quote ’
  '\u201A': "'", // single low-9 quote ‚
  '\u2014': '--', // em-dash —
  '\u2015': '--', // horizontal bar ―
  '\u2013': '-', // en-dash –
  '\u2010': '-', // hyphen ‐
  '\u2011': '-', // non-breaking hyphen ‑
  '\u2012': '-', // figure dash ‒
  '\u2212': '-', // minus sign −
  '\u2026': '...', // ellipsis …
  '\u2022': '-', // bullet •
  '\u25CF': '-', // black circle ●
  '\u25E6': '-', // white bullet ◦
  '\u25AA': '-', // small black square ▪
  '\u2023': '-', // triangular bullet ‣
  '\u00A0': ' ', // non-breaking space
  '\u2002': ' ', // en space
  '\u2003': ' ', // em space
  '\u2007': ' ', // figure space
  '\u2009': ' ', // thin space
  '\u200A': ' ', // hair space
  '\u202F': ' ', // narrow no-break space
  '\u205F': ' ', // medium mathematical space
  '\u3000': ' ', // ideographic space
};

const SILENT_STRIP_FORMAT_CHARS = new Set<string>([
  '\u200B', // zero-width space
  '\u200C', // zero-width non-joiner
  '\u200D', // zero-width joiner
  '\uFEFF', // BOM / ZWNBSP
  '\u00AD', // soft hyphen
  '\uFE0E', // variation selector-15
  '\uFE0F', // variation selector-16
]);

// Non-decomposing Latin characters whose stroke/hook doesn't split under Unicode NFD
const NON_NFD_LATIN_FALLBACKS: Record<string, string> = {
  '\u0141': 'L', // Ł
  '\u0142': 'l', // ł
  '\u0110': 'D', // Đ
  '\u0111': 'd', // đ
  '\u0131': 'i', // ı (dotless i)
  '\u0237': 'j', // ȷ (dotless j)
};

// Windows-1252 (WinAnsi) printable characters mapped outside U+0020..U+00FF
const WINANSI_EXTENDED_CODEPOINTS = new Set<number>([
  0x20ac, // €
  0x0192, // ƒ
  0x2020, // †
  0x2021, // ‡
  0x02c6, // ˆ
  0x2030, // ‰
  0x0160, // Š
  0x2039, // ‹
  0x0152, // Œ
  0x017d, // Ž
  0x02dc, // ˜
  0x2122, // ™
  0x0161, // š
  0x203a, // ›
  0x0153, // œ
  0x017e, // ž
  0x0178, // Ÿ
]);

export interface DiacriticFallbackEntry {
  from: string;
  to: string;
}

export interface SanitizeWinAnsiResult {
  text: string;
  changed: boolean;
  typographicNormalizedCount: number;
  diacriticFallbacks: DiacriticFallbackEntry[];
  strippedOutliers: string[];
  strippedControlCount: number;
}

export function isCharSupportedByWinAnsi(ch: string, font?: PDFFont): boolean {
  if (!ch) return false;
  const code = ch.codePointAt(0);
  if (code === undefined) return false;
  if (ch.length > 2) return false;
  const inWinAnsiTable =
    (code >= 0x20 && code <= 0x7e) ||
    (code >= 0xa1 && code <= 0xff && code !== 0xad) ||
    WINANSI_EXTENDED_CODEPOINTS.has(code);
  if (!inWinAnsiTable) return false;
  if (font) {
    try {
      font.encodeText(ch);
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Returns true when every printable character in `text` can be encoded directly
 * with WinAnsiEncoding (Standard 14 PDF fonts) without lossy fallback or stripping.
 */
export function canEncodeWinAnsi(text: string): boolean {
  if (!text) return true;
  const s = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').normalize('NFC');
  const graphemes = segmentGraphemes(s);
  for (const g of graphemes) {
    if (g === '\n' || g === '\t' || SILENT_STRIP_FORMAT_CHARS.has(g)) {
      continue;
    }
    const firstCode = g.codePointAt(0);
    if (
      firstCode !== undefined &&
      ((firstCode < 0x20 && g !== '\n' && g !== '\t') || firstCode === 0x7f)
    ) {
      continue;
    }
    if (!isCharSupportedByWinAnsi(g)) {
      return false;
    }
  }
  return true;
}

function segmentGraphemes(text: string): string[] {
  const IntlObj = Intl as unknown as {
    Segmenter?: new (
      locales?: string | string[],
      options?: { granularity: 'grapheme' | 'word' | 'sentence' }
    ) => { segment: (input: string) => Iterable<{ segment: string }> };
  };
  if (typeof Intl !== 'undefined' && typeof IntlObj.Segmenter === 'function') {
    const seg = new IntlObj.Segmenter(undefined, { granularity: 'grapheme' });
    const out: string[] = [];
    for (const part of seg.segment(text)) {
      if (part.segment) out.push(part.segment);
    }
    return out;
  }
  return Array.from(text);
}

function stripCombiningAndSelectors(s: string): string {
  return s.replace(/[\u0300-\u036f\uFE00-\uFE0F\u200D]/g, '');
}

function tryDiacriticFallback(grapheme: string, font?: PDFFont): string | null {
  const mappedDirect = NON_NFD_LATIN_FALLBACKS[grapheme];
  if (mappedDirect && isCharSupportedByWinAnsi(mappedDirect, font)) {
    return mappedDirect;
  }
  const nfdStripped = grapheme
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (!nfdStripped || nfdStripped === grapheme) {
    // Check character-by-character for non-NFD Latin fallbacks inside multi-codepoint cluster
    const replaced = Array.from(nfdStripped || grapheme)
      .map((c) => NON_NFD_LATIN_FALLBACKS[c] ?? c)
      .join('');
    if (replaced && replaced !== grapheme) {
      const ok = Array.from(replaced).every((c) => isCharSupportedByWinAnsi(c, font));
      if (ok) return replaced;
    }
    return null;
  }
  const cleanedChars = Array.from(nfdStripped).map((c) => NON_NFD_LATIN_FALLBACKS[c] ?? c);
  const candidate = cleanedChars.join('');
  if (
    candidate.length > 0 &&
    Array.from(candidate).every((c) => isCharSupportedByWinAnsi(c, font))
  ) {
    return candidate;
  }
  return null;
}

/**
 * Sanitizes text for WinAnsi PDF encoding with detailed reporting:
 * 1) Silently normalizes smart quotes, dashes, ellipses, bullets, NBSP, and invisible format chars.
 * 2) Preserves native WinAnsi Western European accented characters (via NFC normalization first).
 * 3) Uses NFD diacritic fallback where applicable and records fallback entries.
 * 4) Strips unsupported outliers (emojis, unsupported scripts/symbols) and records unique outliers.
 */
export function sanitizeTextForWinAnsiDetailed(
  input: string,
  options?: { font?: PDFFont; preserveTabs?: boolean }
): SanitizeWinAnsiResult {
  const font = options?.font;
  const preserveTabs = options?.preserveTabs ?? true;

  let s = (input || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').normalize('NFC');
  if (!preserveTabs) {
    s = expandTabsInString(s, 4);
  }

  let out = '';
  let typographicNormalizedCount = 0;
  let strippedControlCount = 0;
  const diacriticFallbacks: DiacriticFallbackEntry[] = [];
  const seenFallbacks = new Set<string>();
  const strippedOutliers: string[] = [];
  const seenOutliers = new Set<string>();

  const recordFallback = (from: string, to: string) => {
    const key = `${from}->${to}`;
    if (!seenFallbacks.has(key)) {
      seenFallbacks.add(key);
      diacriticFallbacks.push({ from, to });
    }
  };

  const recordOutlier = (raw: string) => {
    const cleanDisplay = raw.replace(/[\uFE0E\uFE0F]/g, '').trim() || raw;
    if (cleanDisplay && !seenOutliers.has(cleanDisplay)) {
      seenOutliers.add(cleanDisplay);
      strippedOutliers.push(cleanDisplay);
    }
  };

  const graphemes = segmentGraphemes(s);
  for (const g of graphemes) {
    if (g === '\n' || (preserveTabs && g === '\t')) {
      out += g;
      continue;
    }

    if (SILENT_STRIP_FORMAT_CHARS.has(g)) {
      continue;
    }

    const firstCode = g.codePointAt(0);
    if (
      firstCode !== undefined &&
      ((firstCode < 0x20 && g !== '\n' && g !== '\t') || firstCode === 0x7f)
    ) {
      strippedControlCount++;
      continue;
    }

    if (TYPOGRAPHIC_NORMALIZATIONS[g] !== undefined) {
      const repl = TYPOGRAPHIC_NORMALIZATIONS[g];
      if (!font || Array.from(repl).every((c) => isCharSupportedByWinAnsi(c, font))) {
        out += repl;
      } else {
        out += ' ';
      }
      typographicNormalizedCount++;
      continue;
    }

    // Native WinAnsi single codepoint check (handles ASCII + Western European accents)
    if (isCharSupportedByWinAnsi(g, font)) {
      out += g;
      continue;
    }

    // Multi-codepoint cluster: strip variation selectors / zero-width joiners cleanly if base is typographic/WinAnsi
    const strippedCluster = stripCombiningAndSelectors(g);
    if (strippedCluster && strippedCluster !== g) {
      if (TYPOGRAPHIC_NORMALIZATIONS[strippedCluster] !== undefined) {
        const repl = TYPOGRAPHIC_NORMALIZATIONS[strippedCluster];
        out += repl;
        typographicNormalizedCount++;
        continue;
      }
      if (isCharSupportedByWinAnsi(strippedCluster, font)) {
        out += strippedCluster;
        continue;
      }
    }

    // NFD diacritic fallback
    const fallback = tryDiacriticFallback(g, font);
    if (fallback !== null) {
      out += fallback;
      recordFallback(g, fallback);
      continue;
    }

    // True unsupported outlier -> strip cleanly and report
    recordOutlier(g);
  }

  return {
    text: out,
    changed: out !== (input || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n'),
    typographicNormalizedCount,
    diacriticFallbacks,
    strippedOutliers,
    strippedControlCount,
  };
}

/**
 * Formats a concise toast notification when unsupported outliers were stripped
 * or NFD diacritic fallbacks were used. Returns null when zero-friction only.
 */
export function formatSanitizationToast(result: SanitizeWinAnsiResult): string | null {
  const parts: string[] = [];
  if (result.strippedOutliers.length > 0) {
    const shown = result.strippedOutliers.slice(0, 8).join(', ');
    const more =
      result.strippedOutliers.length > 8 ? ` (+${result.strippedOutliers.length - 8} more)` : '';
    parts.push(`Filtered out unsupported characters: ${shown}${more}`);
  }
  if (result.diacriticFallbacks.length > 0) {
    const shown = result.diacriticFallbacks
      .slice(0, 6)
      .map((f) => `${f.from}->${f.to}`)
      .join(', ');
    const more =
      result.diacriticFallbacks.length > 6
        ? ` (+${result.diacriticFallbacks.length - 6} more)`
        : '';
    parts.push(`Normalized accents for PDF: ${shown}${more}`);
  }
  if (parts.length === 0 && result.strippedControlCount > 0) {
    parts.push(`Cleaned ${result.strippedControlCount} unsupported control character(s).`);
  }
  return parts.length > 0 ? parts.join(' | ') : null;
}

/**
 * Collects candidate ASCII/Latin fallback characters that `sanitizeTextForCustomFontDetailed`
 * may map to when a glyph in `input` is missing from a custom font. Callers building a custom
 * font subset should include these characters alongside the raw text so fallback glyphs are
 * actually present in the embedded subset instead of encoding `.notdef` (GID 0).
 */
export function collectCustomFontFallbackChars(input: string): string[] {
  if (!input) return [];
  const s = input.replace(/\r\n/g, '\n').replace(/\r/g, '\n').normalize('NFC');
  const out = new Set<string>();
  const addChars = (str: string | undefined) => {
    if (!str) return;
    for (const ch of Array.from(str)) {
      const code = ch.codePointAt(0);
      if (code === undefined || code < 0x20 || code === 0x7f) continue;
      out.add(ch);
    }
  };
  const graphemes = segmentGraphemes(s);
  for (const g of graphemes) {
    if (g === '\n' || g === '\t' || SILENT_STRIP_FORMAT_CHARS.has(g)) continue;
    const cp = g.codePointAt(0);
    if (cp !== undefined && cp >= 0x20 && cp <= 0x7e && g.length === 1) continue;

    if (TYPOGRAPHIC_NORMALIZATIONS[g] !== undefined) {
      addChars(TYPOGRAPHIC_NORMALIZATIONS[g]);
    }
    const strippedCluster = stripCombiningAndSelectors(g);
    if (strippedCluster && strippedCluster !== g) {
      addChars(strippedCluster);
      if (TYPOGRAPHIC_NORMALIZATIONS[strippedCluster] !== undefined) {
        addChars(TYPOGRAPHIC_NORMALIZATIONS[strippedCluster]);
      }
    }
    if (NON_NFD_LATIN_FALLBACKS[g] !== undefined) {
      addChars(NON_NFD_LATIN_FALLBACKS[g]);
    }
    const nfdStripped = g.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const candidate = Array.from(nfdStripped || g)
      .map((c) => NON_NFD_LATIN_FALLBACKS[c] ?? c)
      .join('');
    if (candidate && candidate !== g) {
      addChars(candidate);
    }
  }
  return Array.from(out);
}

/**
 * Sanitizes text for an embedded TrueType/OpenType custom PDFFont (via @pdf-lib/fontkit).
 * Preserves Unicode characters supported by the embedded font subset and only falls back or strips
 * control characters or glyphs reported missing / absent from the subset / rejected by font.encodeText().
 */
export function sanitizeTextForCustomFontDetailed(
  input: string,
  options?: {
    font?: PDFFont;
    missingChars?: ReadonlySet<string>;
    isSubset?: boolean;
    subsetChars?: ReadonlySet<string>;
    preserveTabs?: boolean;
  }
): SanitizeWinAnsiResult {
  const font = options?.font;
  const missingChars = options?.missingChars;
  const isSubset = Boolean(options?.isSubset);
  const subsetChars = options?.subsetChars;
  const preserveTabs = options?.preserveTabs ?? true;

  let s = (input || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').normalize('NFC');
  if (!preserveTabs) {
    s = expandTabsInString(s, 4);
  }

  const isSupported = (chunk: string): boolean => {
    if (!chunk) return false;
    for (const ch of Array.from(chunk)) {
      if (missingChars && missingChars.has(ch)) return false;
      if (isSubset && subsetChars && !subsetChars.has(ch)) return false;
    }
    if (font) {
      try {
        font.encodeText(chunk);
      } catch {
        return false;
      }
    }
    return true;
  };

  let out = '';
  let typographicNormalizedCount = 0;
  let strippedControlCount = 0;
  const diacriticFallbacks: DiacriticFallbackEntry[] = [];
  const seenFallbacks = new Set<string>();
  const strippedOutliers: string[] = [];
  const seenOutliers = new Set<string>();

  const recordFallback = (from: string, to: string) => {
    const key = `${from}->${to}`;
    if (!seenFallbacks.has(key)) {
      seenFallbacks.add(key);
      diacriticFallbacks.push({ from, to });
    }
  };

  const recordOutlier = (raw: string) => {
    const cleanDisplay = raw.replace(/[\uFE0E\uFE0F]/g, '').trim() || raw;
    if (cleanDisplay && !seenOutliers.has(cleanDisplay)) {
      seenOutliers.add(cleanDisplay);
      strippedOutliers.push(cleanDisplay);
    }
  };

  const graphemes = segmentGraphemes(s);
  for (const g of graphemes) {
    if (g === '\n' || (preserveTabs && g === '\t')) {
      out += g;
      continue;
    }

    if (SILENT_STRIP_FORMAT_CHARS.has(g)) {
      continue;
    }

    const firstCode = g.codePointAt(0);
    if (
      firstCode !== undefined &&
      ((firstCode < 0x20 && g !== '\n' && g !== '\t') || firstCode === 0x7f)
    ) {
      strippedControlCount++;
      continue;
    }

    if (isSupported(g)) {
      out += g;
      continue;
    }

    if (TYPOGRAPHIC_NORMALIZATIONS[g] !== undefined) {
      const repl = TYPOGRAPHIC_NORMALIZATIONS[g];
      if (isSupported(repl)) {
        out += repl;
        typographicNormalizedCount++;
        continue;
      }
    }

    const strippedCluster = stripCombiningAndSelectors(g);
    if (strippedCluster && strippedCluster !== g) {
      if (isSupported(strippedCluster)) {
        out += strippedCluster;
        continue;
      }
      if (TYPOGRAPHIC_NORMALIZATIONS[strippedCluster] !== undefined) {
        const repl = TYPOGRAPHIC_NORMALIZATIONS[strippedCluster];
        if (isSupported(repl)) {
          out += repl;
          typographicNormalizedCount++;
          continue;
        }
      }
    }

    const mappedDirect = NON_NFD_LATIN_FALLBACKS[g];
    if (mappedDirect && isSupported(mappedDirect)) {
      out += mappedDirect;
      recordFallback(g, mappedDirect);
      continue;
    }

    const nfdStripped = g.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const candidate = Array.from(nfdStripped || g)
      .map((c) => NON_NFD_LATIN_FALLBACKS[c] ?? c)
      .join('');
    if (candidate && candidate !== g && isSupported(candidate)) {
      out += candidate;
      recordFallback(g, candidate);
      continue;
    }

    recordOutlier(g);
  }

  return {
    text: out,
    changed: out !== (input || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n'),
    typographicNormalizedCount,
    diacriticFallbacks,
    strippedOutliers,
    strippedControlCount,
  };
}

/**
 * Sanitizes an annotation's text and inline RichTextRun[] while preserving formatting overrides
 * across runs and aggregating outlier/fallback statistics.
 */
export function sanitizeAnnotationContent(
  annot: PdfAnnotation,
  pickFontFn?: (style: AnnotationStyle, text?: string) => PDFFont | undefined,
  getCustomFontMeta?: (
    style: AnnotationStyle,
    text?: string
  ) => {
    font: PDFFont;
    missingChars: ReadonlySet<string>;
    isSubset?: boolean;
    subsetChars?: ReadonlySet<string>;
  } | null
): {
  text: string;
  runs?: RichTextRun[];
  report: SanitizeWinAnsiResult;
  changed: boolean;
} {
  const aggOutliers: string[] = [];
  const seenOutliers = new Set<string>();
  const aggFallbacks: DiacriticFallbackEntry[] = [];
  const seenFallbacks = new Set<string>();
  let typographicNormalizedCount = 0;
  let strippedControlCount = 0;

  const mergeReport = (r: SanitizeWinAnsiResult) => {
    typographicNormalizedCount += r.typographicNormalizedCount;
    strippedControlCount += r.strippedControlCount;
    for (const o of r.strippedOutliers) {
      if (!seenOutliers.has(o)) {
        seenOutliers.add(o);
        aggOutliers.push(o);
      }
    }
    for (const f of r.diacriticFallbacks) {
      const k = `${f.from}->${f.to}`;
      if (!seenFallbacks.has(k)) {
        seenFallbacks.add(k);
        aggFallbacks.push(f);
      }
    }
  };

  const sanitizeForStyle = (raw: string, style: AnnotationStyle): SanitizeWinAnsiResult => {
    const customMeta = getCustomFontMeta ? getCustomFontMeta(style, raw) : null;
    if (customMeta) {
      return sanitizeTextForCustomFontDetailed(raw, {
        font: customMeta.font,
        missingChars: customMeta.missingChars,
        isSubset: customMeta.isSubset,
        subsetChars: customMeta.subsetChars,
        preserveTabs: true,
      });
    }
    const font = pickFontFn ? pickFontFn(style, raw) : undefined;
    return sanitizeTextForWinAnsiDetailed(raw, { font, preserveTabs: true });
  };

  const consistentRuns =
    annot.runs &&
    annot.runs.length > 0 &&
    runsToPlainText(annot.runs) === (annot.text || '')
      ? annot.runs
      : null;

  if (consistentRuns) {
    const nextRuns: RichTextRun[] = [];
    for (const run of consistentRuns) {
      const mergedStyle = { ...annot.style, ...(run.style || {}) };
      const res = sanitizeForStyle(run.text, mergedStyle);
      mergeReport(res);
      if (res.text.length > 0) {
        nextRuns.push(run.style ? { text: res.text, style: run.style } : { text: res.text });
      }
    }
    const normalized = normalizeRuns(nextRuns, annot.style);
    const nextText = runsToPlainText(normalized);
    const hasStyledRuns = normalized.some((r) => Boolean(r.style && Object.keys(r.style).length > 0));
    const prevRaw = (annot.text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const changed = nextText !== prevRaw;
    return {
      text: nextText,
      runs: hasStyledRuns ? normalized : undefined,
      changed,
      report: {
        text: nextText,
        changed,
        typographicNormalizedCount,
        diacriticFallbacks: aggFallbacks,
        strippedOutliers: aggOutliers,
        strippedControlCount,
      },
    };
  }

  const res = sanitizeForStyle(annot.text || '', annot.style);
  return {
    text: res.text,
    runs: undefined,
    changed: res.changed,
    report: res,
  };
}

/**
 * Sanitizes text for pdf-lib StandardFonts (WinAnsi encoding).
 * When `expandTabs` is true, tabs are expanded to spaces for plain `drawText` fallbacks;
 * when `expandTabs` is false, `\t` tokens are preserved verbatim for coordinate-based tab stops
 * while all other unsafe control characters and non-WinAnsi glyphs are safely sanitized.
 */
export function sanitizePdfWinAnsiText(
  input: string,
  font?: PDFFont,
  expandTabs = true
): string {
  return sanitizeTextForWinAnsiDetailed(input, {
    font,
    preserveTabs: !expandTabs,
  }).text;
}

/**
 * Finds characters in raw text that would fail WinAnsi encoding on a given PDFFont (for diagnostics).
 */
export function findWinAnsiUnsupportedChars(
  input: string,
  font?: PDFFont
): Array<{ char: string; codeHex: string; index: number }> {
  const issues: Array<{ char: string; codeHex: string; index: number }> = [];
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const code = ch.charCodeAt(0);
    if (ch === '\n' || ch === '\r' || ch === '\t') continue;
    if (code < 0x20) {
      issues.push({
        char: `\\x${code.toString(16).padStart(2, '0')}`,
        codeHex: `0x${code.toString(16).padStart(4, '0').toUpperCase()}`,
        index: i,
      });
      continue;
    }
    if (!isCharSupportedByWinAnsi(ch, font)) {
      issues.push({
        char: ch,
        codeHex: `0x${code.toString(16).padStart(4, '0').toUpperCase()}`,
        index: i,
      });
    }
  }
  return issues;
}

/**
 * Splits RichTextRun[] by newline ('\n') into per-line run arrays so canvas and PDF renderers
 * can lay out aligned lines with mixed inline styling.
 */
export function splitRunsIntoLines(runs: RichTextRun[]): RichTextRun[][] {
  const lines: RichTextRun[][] = [[]];
  for (const run of runs) {
    const parts = run.text.split('\n');
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) {
        lines.push([]);
      }
      if (parts[i].length > 0) {
        lines[lines.length - 1].push(
          run.style ? { text: parts[i], style: run.style } : { text: parts[i] }
        );
      }
    }
  }
  return lines;
}

function isEditableBlockElement(el: HTMLElement): boolean {
  return el.tagName === 'DIV' || el.tagName === 'P' || el.tagName === 'LI';
}

function containsMeaningfulInlineOrBr(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.nodeValue || '').replace(/[\u200B\uFEFF]/g, '').length > 0;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const el = node as HTMLElement;
  if (el.dataset.sentinel === 'true') return false;
  if (el.tagName === 'BR') return true;
  if (isEditableBlockElement(el)) return false;
  for (let i = 0; i < el.childNodes.length; i++) {
    if (containsMeaningfulInlineOrBr(el.childNodes[i])) return true;
  }
  return false;
}

/**
 * Returns true if `brEl` is either our explicit `<br data-sentinel="true">` or a browser-injected
 * trailing placeholder `<br>` (e.g. Chromium leaving `<br>`, `<div><br></div>`, or
 * `<div><span><br></span></div>` after deleting the last character of a line/editor).
 *
 * A `<br>` is treated as a trailing placeholder when nothing meaningful (no non-zero-width text
 * and no subsequent non-sentinel `<br>`) follows it inside its nearest enclosing editable block
 * (or `root` if directly inside `root`) before any next block boundary.
 */
function isTrailingPlaceholderBr(brEl: HTMLElement, root: HTMLElement): boolean {
  if (brEl.dataset.sentinel === 'true') return true;

  let container: HTMLElement = root;
  let parent = brEl.parentElement;
  while (parent && parent !== root) {
    if (isEditableBlockElement(parent)) {
      container = parent;
      break;
    }
    parent = parent.parentElement;
  }

  let cur: Node | null = brEl;
  while (cur && cur !== container) {
    let sib = cur.nextSibling;
    while (sib) {
      if (sib.nodeType === Node.TEXT_NODE) {
        if ((sib.nodeValue || '').replace(/[\u200B\uFEFF]/g, '').length > 0) {
          return false;
        }
      } else if (sib.nodeType === Node.ELEMENT_NODE) {
        const sibEl = sib as HTMLElement;
        if (isEditableBlockElement(sibEl)) {
          // A following block element creates its own line break; this <br> is trailing.
          return true;
        }
        if (sibEl.tagName === 'BR') {
          if (sibEl.dataset.sentinel !== 'true') return false;
        } else if (containsMeaningfulInlineOrBr(sibEl)) {
          return false;
        }
      }
      sib = sib.nextSibling;
    }
    cur = cur.parentNode;
  }

  return true;
}

/**
 * Returns true when a serialized contentEditable HTML fragment represents a visually empty
 * single-line editor (zero visible characters, at most 1 block wrapper and at most 1 `<br>`),
 * such as `""`, `"<br>"`, `"<div><br></div>"`, `"<p><br></p>"`, or empty formatting wrappers
 * around a single `<br>`.
 *
 * Intentionally returns false for multi-line empty states (`<div><br></div><div><br></div>` or
 * `<br><br>`) so intentional blank lines from pressing Enter are preserved.
 */
export function isVisuallyEmptyRichHtml(html: string): boolean {
  if (!html) return true;
  const cleaned = html.replace(/<!--[\s\S]*?-->/g, '').replace(/[\u200B\uFEFF]/g, '');
  const strippedText = cleaned.replace(/<[^>]+>/g, '');
  if (strippedText.length > 0) return false;
  const blockCount = (cleaned.match(/<(div|p|li)\b[^>]*>/gi) || []).length;
  const brCount = (cleaned.match(/<br\b[^>]*>/gi) || []).length;
  return blockCount <= 1 && brCount <= 1;
}

/**
 * Normalizes Chromium/WebKit contentEditable empty-state artifacts so deleting the last
 * character NEVER leaves a phantom `"\n"` or `<br>` / `<div><br></div>` that causes the
 * Typewriter box to jump from 1 row to 2 rows.
 *
 * INVARIANT (preserve across future refactors):
 * - In Chromium, deleting the last character inside a contentEditable element leaves a phantom
 *   `<br>`, `<div><br></div>`, `<p><br></p>`, or empty formatting wrapper around a `<br>` whose
 *   `innerText` is `"\n"`.
 * - When the editor DOM/HTML is visually empty (zero text characters and at most 1 block / 1 `<br>`),
 *   this helper normalizes BOTH `text` and `richHtml` to `""`.
 * - Intentional multi-line content (non-empty text with Enter, or 2+ empty lines) is preserved.
 */
export function normalizeContentEditableEmptyState(input: {
  root?: HTMLElement | null;
  text?: string;
  richHtml?: string;
}): {
  isVisuallyEmpty: boolean;
  text: string;
  richHtml: string;
} {
  const { root } = input;
  if (root) {
    const domText = readPlainTextFromEditable(root);
    const rawHtml = root.innerHTML || '';
    const plainWithoutZws = domText.replace(/[\u200B\uFEFF]/g, '');
    if (plainWithoutZws.length === 0 && isVisuallyEmptyRichHtml(rawHtml)) {
      return {
        isVisuallyEmpty: true,
        text: '',
        richHtml: '',
      };
    }
    return {
      isVisuallyEmpty: false,
      text: domText,
      richHtml: rawHtml,
    };
  }

  const rawText = input.text ?? '';
  const rawHtml = input.richHtml ?? '';
  const textWithoutZws = rawText.replace(/[\u200B\uFEFF]/g, '');

  if (rawHtml) {
    if (
      (textWithoutZws.length === 0 || textWithoutZws === '\n') &&
      isVisuallyEmptyRichHtml(rawHtml)
    ) {
      return {
        isVisuallyEmpty: true,
        text: '',
        richHtml: '',
      };
    }
    return {
      isVisuallyEmpty: false,
      text: rawText,
      richHtml: rawHtml,
    };
  }

  if (textWithoutZws.length === 0 || textWithoutZws === '\n') {
    return {
      isVisuallyEmpty: true,
      text: '',
      richHtml: '',
    };
  }

  return {
    isVisuallyEmpty: false,
    text: rawText,
    richHtml: rawHtml,
  };
}

/**
 * Reads plain text from our rich-text contentEditable root, ignoring sentinel and browser-injected
 * trailing placeholder `<br>` elements.
 * Handles leading/consecutive/trailing empty block lines accurately (`"\nabc"`, `"a\n\nb"`, `"abc\n"`).
 */
export function readPlainTextFromEditable(root: HTMLElement): string {
  let out = '';
  let sawBlockOrInlineContent = false;
  let lastWasExplicitBr = false;

  const walk = (node: Node, isRootEl: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const val = node.nodeValue || '';
      if (val.length > 0) {
        out += val;
        sawBlockOrInlineContent = true;
        lastWasExplicitBr = false;
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.dataset.sentinel === 'true') return;
    if (el.tagName === 'BR') {
      if (isTrailingPlaceholderBr(el, root)) return;
      out += '\n';
      sawBlockOrInlineContent = true;
      lastWasExplicitBr = true;
      return;
    }
    const isBlock = !isRootEl && isEditableBlockElement(el);
    if (isBlock) {
      if (sawBlockOrInlineContent && !lastWasExplicitBr) {
        out += '\n';
      }
      sawBlockOrInlineContent = true;
      lastWasExplicitBr = false;
    }
    el.childNodes.forEach((child) => walk(child, false));
  };

  walk(root, true);
  return out;
}

/**
 * Computes linear character offsets [start, end] relative to readPlainTextFromEditable(root).
 */
export function getEditableSelectionOffsets(root: HTMLElement): { start: number; end: number } | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return null;
  }

  const measureOffsetTo = (targetNode: Node, targetOffset: number): number => {
    let count = 0;
    let found = false;
    let sawBlockOrInlineContent = false;
    let lastWasExplicitBr = false;

    const walk = (node: Node, isRootEl: boolean) => {
      if (found) return;

      if (node.nodeType === Node.TEXT_NODE) {
        const len = (node.nodeValue || '').length;
        if (node === targetNode) {
          count += Math.min(targetOffset, len);
          found = true;
          return;
        }
        if (len > 0) {
          count += len;
          sawBlockOrInlineContent = true;
          lastWasExplicitBr = false;
        }
        return;
      }

      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node as HTMLElement;
      if (el.dataset.sentinel === 'true') {
        if (node === targetNode) found = true;
        return;
      }
      if (el.tagName === 'BR') {
        if (node === targetNode) {
          found = true;
          return;
        }
        if (isTrailingPlaceholderBr(el, root)) {
          return;
        }
        count += 1;
        sawBlockOrInlineContent = true;
        lastWasExplicitBr = true;
        return;
      }

      const isBlock = !isRootEl && isEditableBlockElement(el);
      if (isBlock) {
        if (sawBlockOrInlineContent && !lastWasExplicitBr) {
          count += 1;
        }
        sawBlockOrInlineContent = true;
        lastWasExplicitBr = false;
      }

      if (node === targetNode) {
        const kids = Array.from(el.childNodes);
        for (let i = 0; i < Math.min(targetOffset, kids.length); i++) {
          walk(kids[i], false);
          if (found) return;
        }
        found = true;
        return;
      }

      for (let i = 0; i < el.childNodes.length; i++) {
        walk(el.childNodes[i], false);
        if (found) return;
      }
    };

    walk(root, true);
    return count;
  };

  const a = measureOffsetTo(range.startContainer, range.startOffset);
  const b = range.collapsed ? a : measureOffsetTo(range.endContainer, range.endOffset);
  return { start: Math.min(a, b), end: Math.max(a, b) };
}

/**
 * Restores linear character selection offsets [start, end] inside a contentEditable element.
 */
export function setEditableSelectionOffsets(
  root: HTMLElement,
  start: number,
  end: number
): boolean {
  const sel = window.getSelection();
  if (!sel) return false;

  const totalText = readPlainTextFromEditable(root);
  const targetStart = Math.max(0, Math.min(totalText.length, start));
  const targetEnd = Math.max(0, Math.min(totalText.length, end));

  const locate = (offsetTarget: number): { node: Node; offset: number } => {
    let remaining = offsetTarget;
    let lastPos: { node: Node; offset: number } = { node: root, offset: 0 };
    let sawBlockOrInlineContent = false;
    let lastWasExplicitBr = false;

    const walk = (node: Node, isRootEl: boolean): { node: Node; offset: number } | null => {
      if (node.nodeType === Node.TEXT_NODE) {
        const len = (node.nodeValue || '').length;
        if (len > 0) {
          lastPos = { node, offset: len };
          sawBlockOrInlineContent = true;
          lastWasExplicitBr = false;
        }
        if (remaining <= len) {
          return { node, offset: remaining };
        }
        remaining -= len;
        return null;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return null;
      const el = node as HTMLElement;
      if (el.dataset.sentinel === 'true') return null;

      if (el.tagName === 'BR') {
        if (isTrailingPlaceholderBr(el, root)) return null;
        if (remaining === 0) {
          const parent = el.parentNode || root;
          const idx = Array.prototype.indexOf.call(parent.childNodes, el);
          return { node: parent, offset: Math.max(0, idx) };
        }
        remaining = Math.max(0, remaining - 1);
        sawBlockOrInlineContent = true;
        lastWasExplicitBr = true;
        return null;
      }

      const isBlock = !isRootEl && isEditableBlockElement(el);
      if (isBlock) {
        if (sawBlockOrInlineContent && !lastWasExplicitBr) {
          remaining = Math.max(0, remaining - 1);
        }
        sawBlockOrInlineContent = true;
        lastWasExplicitBr = false;
      }

      for (let i = 0; i < el.childNodes.length; i++) {
        const hit = walk(el.childNodes[i], false);
        if (hit) return hit;
      }

      // Empty line block (e.g. <div data-line-idx><br data-sentinel="true"/></div>) at offset 0
      if (isBlock && remaining === 0) {
        return { node: el, offset: 0 };
      }
      if (isBlock) {
        lastPos = { node: el, offset: 0 };
      }
      return null;
    };

    const res = walk(root, true);
    return res || lastPos;
  };

  try {
    const startLoc = locate(targetStart);
    const endLoc = targetEnd === targetStart ? startLoc : locate(targetEnd);
    const range = document.createRange();
    range.setStart(startLoc.node, startLoc.offset);
    range.setEnd(endLoc.node, endLoc.offset);
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
  } catch {
    return false;
  }
}

function escapeXmlEntities(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatCssFontFamilyName(family?: string): string {
  const cleaned = (family || 'Helvetica').replace(/['"]/g, '').trim();
  if (!cleaned) return 'Helvetica';
  const lower = cleaned.toLowerCase();
  if (lower.includes('times')) return 'Times New Roman';
  if (lower.includes('courier')) return 'Courier';
  if (lower.includes('helvetica') || lower.includes('arial')) return 'Helvetica';
  return cleaned;
}

function formatCssFontFamilyValue(familyName: string): string {
  return /\s/.test(familyName) ? `'${familyName}'` : familyName;
}

function normalizePdfHexColor(color?: string): string {
  const raw = (color || '').trim();
  if (!raw || raw.toLowerCase() === 'transparent') return '#000000';
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
    const r = raw[1];
    const g = raw[2];
    const b = raw[3];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return '#000000';
}

function formatPtNumber(size: number): string {
  const clamped = Math.max(4, Math.min(300, Math.round(size * 10) / 10));
  return Number.isInteger(clamped) ? String(clamped) : String(clamped);
}

/**
 * Builds an ISO 32000-1 `/DS` Default Style CSS string from an AnnotationStyle.
 * Example: `font: 12pt Helvetica; color: #000000; text-align: left`
 */
export function buildPdfDefaultStyleString(style: AnnotationStyle): string {
  const fontSizePt = style.fontSize && style.fontSize > 0 ? style.fontSize : 12;
  const familyName = formatCssFontFamilyName(style.fontFamily);
  const fontParts: string[] = [];
  if (style.fontStyle === 'italic') fontParts.push('italic');
  if (style.fontWeight === 'bold') fontParts.push('bold');
  fontParts.push(`${formatPtNumber(fontSizePt)}pt`);
  fontParts.push(formatCssFontFamilyValue(familyName));
  const color = normalizePdfHexColor(style.textColor);
  const align =
    style.textAlign === 'center' || style.textAlign === 'right' || style.textAlign === 'justify'
      ? style.textAlign
      : 'left';
  return `font: ${fontParts.join(' ')}; color: ${color}; text-align: ${align}`;
}

/**
 * Serializes `RichTextRun[]` into an ISO 32000-1 `/RV` XHTML rich-text value string
 * compatible with Adobe Acrobat and Foxit PDF readers.
 */
export function serializeRunsToPdfRichTextXhtml(
  runs: RichTextRun[],
  baseStyle: AnnotationStyle,
  textAlign?: string
): string {
  const normalized = normalizeRuns(runs, baseStyle);
  const lines = splitRunsIntoLines(normalized);

  const align =
    textAlign === 'center' || textAlign === 'right' || textAlign === 'justify'
      ? textAlign
      : baseStyle.textAlign === 'center' ||
        baseStyle.textAlign === 'right' ||
        baseStyle.textAlign === 'justify'
      ? baseStyle.textAlign
      : 'left';

  const baseFamily = formatCssFontFamilyName(baseStyle.fontFamily);
  const baseSize = baseStyle.fontSize && baseStyle.fontSize > 0 ? baseStyle.fontSize : 12;
  const baseBold = baseStyle.fontWeight === 'bold';
  const baseItalic = baseStyle.fontStyle === 'italic';
  const baseUnderline = Boolean(baseStyle.underline);
  const baseColor = normalizePdfHexColor(baseStyle.textColor);

  const pStyleAttr = align !== 'left' ? ` style="text-align:${align};"` : '';

  const paragraphs = lines.map((line) => {
    if (line.length === 0) {
      return `<p${pStyleAttr}>&#160;</p>`;
    }

    const segHtml = line
      .map((seg) => {
        const escaped = escapeXmlEntities(seg.text);
        if (!seg.style) return escaped;

        const cssDecls: string[] = [];
        if (seg.style.fontFamily !== undefined) {
          const segFamily = formatCssFontFamilyName(seg.style.fontFamily);
          if (segFamily !== baseFamily) {
            cssDecls.push(`font-family:${formatCssFontFamilyValue(segFamily)}`);
          }
        }
        if (seg.style.fontSize !== undefined && seg.style.fontSize > 0) {
          if (Math.abs(seg.style.fontSize - baseSize) > 0.05) {
            cssDecls.push(`font-size:${formatPtNumber(seg.style.fontSize)}pt`);
          }
        }
        if (seg.style.fontWeight !== undefined) {
          const segBold = seg.style.fontWeight === 'bold';
          if (segBold !== baseBold) {
            cssDecls.push(`font-weight:${segBold ? 'bold' : 'normal'}`);
          }
        }
        if (seg.style.fontStyle !== undefined) {
          const segItalic = seg.style.fontStyle === 'italic';
          if (segItalic !== baseItalic) {
            cssDecls.push(`font-style:${segItalic ? 'italic' : 'normal'}`);
          }
        }
        if (seg.style.textColor !== undefined) {
          const segColor = normalizePdfHexColor(seg.style.textColor);
          if (segColor !== baseColor) {
            cssDecls.push(`color:${segColor}`);
          }
        }
        if (seg.style.underline !== undefined) {
          const segUnderline = Boolean(seg.style.underline);
          if (segUnderline !== baseUnderline) {
            cssDecls.push(`text-decoration:${segUnderline ? 'underline' : 'none'}`);
          }
        }

        if (cssDecls.length === 0) return escaped;
        return `<span style="${cssDecls.join(';')}">${escaped}</span>`;
      })
      .join('');

    return `<p${pStyleAttr}>${segHtml || '&#160;'}</p>`;
  });

  return `<?xml version="1.0"?><body xmlns="http://www.w3.org/1999/xhtml" xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/" xfa:APIVersion="Acrobat:21.0.0" xfa:spec="2.0.2">${paragraphs.join('')}</body>`;
}

