export type CommandCategory = 'Tool' | 'Action' | 'Form' | 'View' | 'Setting';

export type SettingsTabId =
  | 'general'
  | 'proximity'
  | 'groups'
  | 'inspector'
  | 'ocr'
  | 'performance';

export interface CommandItem {
  id: string;
  title: string;
  category: CommandCategory;
  location: string;
  keywords: string[];
  shortcut?: string;
  settingsTabId?: SettingsTabId;
  popular?: boolean;
  run: () => void;
}

export interface SettingCatalogEntry {
  id: string;
  title: string;
  location: string;
  settingsTabId: SettingsTabId;
  keywords: string[];
  popular?: boolean;
}

/**
 * Shared metadata catalog for every Settings tab & section in SnapSettingsModal.
 * Used by both the global Command Palette (Ctrl+K) and the Settings modal header search.
 */
export const SETTINGS_SEARCH_CATALOG: SettingCatalogEntry[] = [
  {
    id: 'setting-general',
    title: 'General Settings',
    location: 'Settings → General',
    settingsTabId: 'general',
    popular: true,
    keywords: [
      'preferences',
      'options',
      'app settings',
      'configuration',
      'defaults',
      'general',
      'behavior',
    ],
  },
  {
    id: 'setting-startup-closing',
    title: 'Startup & Closing',
    location: 'Settings → General',
    settingsTabId: 'general',
    keywords: [
      'restore tabs',
      'reopen',
      'session',
      'startup',
      'launch',
      'close confirmation',
      'unsaved changes',
      'exit',
      'quit',
      'blank startup',
    ],
  },
  {
    id: 'setting-windows-drag-drop',
    title: 'Windows & Drag-and-Drop',
    location: 'Settings → General',
    settingsTabId: 'general',
    keywords: [
      'new window',
      'new tab',
      'open pdf in new window',
      'drag and drop',
      'detach tab',
      'multi window',
      'window behavior',
      'import',
    ],
  },
  {
    id: 'setting-saving-exporting',
    title: 'Saving & Exporting Filename Templates',
    location: 'Settings → General',
    settingsTabId: 'general',
    keywords: [
      'filename template',
      'save as name',
      'export naming',
      'suffix',
      'edited',
      'output filename',
      'default filename',
      'auto naming',
      'save settings',
    ],
  },
  {
    id: 'setting-updates',
    title: 'App Updates & Version',
    location: 'Settings → General',
    settingsTabId: 'general',
    keywords: [
      'check for updates',
      'update',
      'upgrade',
      'version',
      'release',
      'changelog',
      'about',
    ],
  },
  {
    id: 'setting-snapping-proximity',
    title: 'Snapping Settings & Proximity',
    location: 'Settings → Snapping',
    settingsTabId: 'proximity',
    popular: true,
    keywords: [
      'snap',
      'align',
      'magnet',
      'snap radius',
      'proximity',
      'distance',
      'tolerance',
      'threshold',
      'baseline',
      'writing line',
      'crosshairs',
      'unsnapped crosshairs',
      'guides',
      'grid',
      'padding',
      'gap',
      'border',
      'margin',
      'print margins',
    ],
  },
  {
    id: 'setting-pages-groups',
    title: 'Pages & Imported Page Groups',
    location: 'Settings → Pages',
    settingsTabId: 'groups',
    keywords: [
      'page groups',
      'imported groups',
      'stacks',
      'pin group',
      'split groups',
      'sections',
      'combine',
      'merge groups',
      'pages settings',
    ],
  },
  {
    id: 'setting-inspector',
    title: 'Debug Inspector & Snap Overlays',
    location: 'Settings → Inspector',
    settingsTabId: 'inspector',
    keywords: [
      'inspector',
      'debug',
      'vector lines',
      'raster lines',
      'line detection',
      'snap overlays',
      'debug overlay',
      'coordinates',
      'geometry',
      'text items',
      'troubleshoot',
    ],
  },
  {
    id: 'setting-ocr-diagnostics',
    title: 'OCR Settings & Scan Diagnostics',
    location: 'Settings → OCR',
    settingsTabId: 'ocr',
    keywords: [
      'ocr',
      'optical character recognition',
      'scanned pdf',
      'searchable text',
      'word spacing',
      'space gap multiplier',
      'deskew log',
      'straighten diagnostics',
      'fast ocr',
      'accurate ocr',
      'recognize text',
    ],
  },
  {
    id: 'setting-performance-memory',
    title: 'Performance, Memory & Render Engine',
    location: 'Settings → Performance',
    settingsTabId: 'performance',
    popular: true,
    keywords: [
      'performance',
      'memory',
      'ram',
      'ram budget',
      'cache',
      'page cache',
      'gpu',
      'crash cap',
      'speed',
      'slow',
      'lag',
      'pdfium',
      'render engine',
      'tiles',
      'hardware',
      'activity monitor',
      'blueprint cache',
    ],
  },
];

function normalizeText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function isSubsequence(needle: string, haystack: string): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  let i = 0;
  for (let j = 0; j < haystack.length && i < needle.length; j++) {
    if (haystack[j] === needle[i]) i++;
  }
  return i === needle.length;
}

/**
 * Optimal String Alignment (Damerau-Levenshtein) distance with early-exit maxDist cap.
 * Handles insertions, deletions, substitutions, and adjacent transpositions.
 */
function boundedDamerauLevenshtein(a: string, b: string, maxDist: number): number {
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  if (lenA === 0) return lenB;
  if (lenB === 0) return lenA;

  // Allocate small flat rows (tokens are short words)
  let prevPrev = new Array<number>(lenB + 1);
  let prev = new Array<number>(lenB + 1);
  let curr = new Array<number>(lenB + 1);

  for (let j = 0; j <= lenB; j++) {
    prev[j] = j;
  }

  for (let i = 1; i <= lenA; i++) {
    curr[0] = i;
    let rowMin = i;
    const chA = a.charCodeAt(i - 1);

    for (let j = 1; j <= lenB; j++) {
      const chB = b.charCodeAt(j - 1);
      const cost = chA === chB ? 0 : 1;

      let best = Math.min(
        prev[j] + 1, // deletion
        curr[j - 1] + 1, // insertion
        prev[j - 1] + cost // substitution
      );

      if (
        i > 1 &&
        j > 1 &&
        chA === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === chB
      ) {
        const transposition = prevPrev[j - 2] + 1;
        if (transposition < best) best = transposition;
      }

      curr[j] = best;
      if (best < rowMin) rowMin = best;
    }

    if (rowMin > maxDist) return maxDist + 1;

    const tmp = prevPrev;
    prevPrev = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[lenB];
}

interface PreparedCommand {
  item: CommandItem;
  normTitle: string;
  compactTitle: string;
  titleWords: string[];
  normLocation: string;
  locationWords: string[];
  normKeywords: string[];
  keywordWords: string[];
}

function prepareCommand(item: CommandItem): PreparedCommand {
  const normTitle = normalizeText(item.title);
  const titleWords = normTitle ? normTitle.split(' ') : [];
  const normLocation = normalizeText(item.location);
  const locationWords = normLocation ? normLocation.split(' ') : [];
  const normKeywords = item.keywords.map(normalizeText).filter(Boolean);
  const kwWordSet = new Set<string>();
  for (const kw of normKeywords) {
    for (const w of kw.split(' ')) {
      if (w) kwWordSet.add(w);
    }
  }
  return {
    item,
    normTitle,
    compactTitle: normTitle.replace(/\s+/g, ''),
    titleWords,
    normLocation,
    locationWords,
    normKeywords,
    keywordWords: Array.from(kwWordSet),
  };
}

function scoreSingleToken(token: string, prep: PreparedCommand): number {
  if (!token) return 0;

  // 1. Title exact word / prefix / substring
  if (prep.normTitle === token) return 260;
  if (prep.normTitle.startsWith(token)) return 210;
  for (const w of prep.titleWords) {
    if (w === token) return 200;
  }
  for (const w of prep.titleWords) {
    if (w.startsWith(token)) return 165;
  }
  if (prep.normTitle.includes(token)) return 130;

  // 2. Keyword / synonym exact / prefix / word-start / substring
  for (const kw of prep.normKeywords) {
    if (kw === token) return 155;
  }
  for (const w of prep.keywordWords) {
    if (w === token) return 145;
  }
  for (const kw of prep.normKeywords) {
    if (kw.startsWith(token)) return 125;
  }
  for (const w of prep.keywordWords) {
    if (w.startsWith(token)) return 115;
  }
  for (const kw of prep.normKeywords) {
    if (kw.includes(token)) return 95;
  }

  // 3. Location breadcrumb words
  for (const w of prep.locationWords) {
    if (w === token) return 90;
    if (w.startsWith(token)) return 75;
  }
  if (prep.normLocation.includes(token)) return 60;

  // 4. Acronym / subsequence match (e.g., "hl" -> "highlight", "sf" -> "save form")
  if (token.length >= 2) {
    // Check initials of title words (e.g. "th" -> "Text Highlight", "ah" -> "Area Highlight")
    if (prep.titleWords.length >= token.length) {
      const initials = prep.titleWords.map((w) => w[0]).join('');
      if (initials.startsWith(token)) return 110;
      if (initials.includes(token)) return 85;
    }
    if (isSubsequence(token, prep.compactTitle)) {
      return 68;
    }
    for (const kw of prep.normKeywords) {
      if (kw.length <= 24 && isSubsequence(token, kw.replace(/\s+/g, ''))) {
        return 52;
      }
    }
  }

  // 5. Typo-tolerant Damerau-Levenshtein matching
  const maxDist = token.length >= 7 ? 2 : token.length >= 4 ? 1 : 0;
  if (maxDist > 0) {
    let bestDist = maxDist + 1;
    let inTitle = false;

    for (const w of prep.titleWords) {
      if (w.length < 3) continue;
      const d = boundedDamerauLevenshtein(token, w, maxDist);
      if (d < bestDist) {
        bestDist = d;
        inTitle = true;
      }
      // Also allow prefix typo when user typed an incomplete misspelled word
      if (w.length > token.length + 1) {
        const prefixSlice = w.slice(0, token.length + 1);
        const dp = boundedDamerauLevenshtein(token, prefixSlice, maxDist);
        if (dp < bestDist) {
          bestDist = dp;
          inTitle = true;
        }
      }
    }

    for (const w of prep.keywordWords) {
      if (w.length < 3) continue;
      const d = boundedDamerauLevenshtein(token, w, maxDist);
      if (d < bestDist) {
        bestDist = d;
        inTitle = false;
      }
      if (w.length > token.length + 1) {
        const prefixSlice = w.slice(0, token.length + 1);
        const dp = boundedDamerauLevenshtein(token, prefixSlice, maxDist);
        if (dp < bestDist) {
          bestDist = dp;
          inTitle = false;
        }
      }
    }

    if (bestDist <= maxDist) {
      if (bestDist === 1) return inTitle ? 72 : 58;
      return inTitle ? 48 : 38;
    }
  }

  return 0;
}

export interface SearchCommandsOptions {
  limit?: number;
  recentIds?: string[];
  category?: CommandCategory;
}

export function searchCommands(
  items: CommandItem[],
  query: string,
  options?: SearchCommandsOptions
): CommandItem[] {
  const limit = options?.limit ?? 20;
  const recentIds = options?.recentIds ?? [];
  const filtered = options?.category
    ? items.filter((item) => item.category === options.category)
    : items;

  const normQuery = normalizeText(query);
  if (!normQuery) {
    const recentRank = new Map<string, number>();
    recentIds.forEach((id, idx) => recentRank.set(id, idx));

    const sortedDefault = [...filtered].sort((a, b) => {
      const ra = recentRank.has(a.id) ? recentRank.get(a.id)! : 9999;
      const rb = recentRank.has(b.id) ? recentRank.get(b.id)! : 9999;
      if (ra !== rb) return ra - rb;
      const pa = a.popular ? 0 : 1;
      const pb = b.popular ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return a.title.localeCompare(b.title);
    });
    return sortedDefault.slice(0, limit);
  }

  const tokens = normQuery.split(' ').filter(Boolean);
  const recentSet = new Set(recentIds);
  const scored: Array<{ item: CommandItem; score: number }> = [];

  for (const item of filtered) {
    const prep = prepareCommand(item);
    let totalScore = 0;
    let allTokensMatched = true;

    for (const token of tokens) {
      const tokenScore = scoreSingleToken(token, prep);
      if (tokenScore <= 0) {
        allTokensMatched = false;
        break;
      }
      totalScore += tokenScore;
    }

    if (!allTokensMatched) continue;

    // Whole-query phrase bonus tiers
    if (prep.normTitle === normQuery) {
      totalScore += 1000;
    } else if (prep.normTitle.startsWith(normQuery)) {
      totalScore += 620;
    } else if (` ${prep.normTitle} `.includes(` ${normQuery} `)) {
      totalScore += 420;
    } else if (prep.normTitle.includes(normQuery)) {
      totalScore += 280;
    } else if (prep.normKeywords.some((kw) => kw === normQuery)) {
      totalScore += 360;
    } else if (prep.normKeywords.some((kw) => kw.startsWith(normQuery))) {
      totalScore += 220;
    } else if (prep.normKeywords.some((kw) => kw.includes(normQuery))) {
      totalScore += 140;
    }

    if (recentSet.has(item.id)) {
      totalScore += 18;
    } else if (item.popular) {
      totalScore += 8;
    }

    scored.push({ item, score: totalScore });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.item.title.localeCompare(b.item.title);
  });

  return scored.slice(0, limit).map((s) => s.item);
}
