import type { SystemFontEntry } from './desktopBridge';

const COMPACT_CORE_FAMILY_NAMES: Record<string, string> = {
  timesnewroman: 'Times New Roman',
  couriernew: 'Courier New',
  arialunicodems: 'Arial Unicode MS',
  helveticaneue: 'Helvetica Neue',
  lucidagrande: 'Lucida Grande',
  lucidasans: 'Lucida Sans',
  centurygothic: 'Century Gothic',
  comicsansms: 'Comic Sans MS',
  trebuchetms: 'Trebuchet MS',
  palatinolinotype: 'Palatino Linotype',
  bookantiqua: 'Book Antiqua',
  franklingothicmedium: 'Franklin Gothic Medium',
};

/**
 * Strips PDF 6-letter subset prefixes (e.g. `ABCDEF+`) and trailing PostScript / weight / italic
 * suffixes (`-BoldItalic`, `-BoldMT`, `-Oblique`, `PSMT`, `MT`, `Bold`, `Italic`, `Regular`, etc.)
 * so flat-edit font triggers and grouped dropdown rows show clean base family names like
 * `Helvetica`, `Arial`, or `Times New Roman` (keeping width variants like `Narrow` / `Condensed`).
 */
export function formatFlatFontFamilyDisplayName(rawName: string | null | undefined): string {
  const trimmed = (rawName || '').trim();
  if (!trimmed) return 'PDF Font';

  // Strip 6-letter PDF subset prefix (e.g. "ABCDEF+Helvetica-Bold")
  const noPrefix = trimmed.replace(/^[A-Z]{6}\+/, '').trim();
  if (!noPrefix) return trimmed;

  let cleaned = noPrefix;
  // Iteratively strip trailing hyphen/comma/space PostScript and style suffixes
  for (let pass = 0; pass < 4; pass++) {
    const prev = cleaned;
    cleaned = cleaned
      .replace(
        /(?:[-,](?:PS-?BoldItalicMT|PS-?BoldObliqueMT|PS-?BoldMT|PS-?ItalicMT|PS-?ObliqueMT|PS-?RegularMT|PSMT|BoldItalicMT|BoldObliqueMT|BoldItalic|BoldOblique|BoldMT|ItalicMT|ObliqueMT|RegularMT|SemiBoldItalic|SemiboldItalic|DemiBoldItalic|ExtraBoldItalic|UltraBoldItalic|MediumItalic|LightItalic|ExtraLightItalic|ThinItalic|BlackItalic|HeavyItalic|Bold|Italic|Oblique|Regular|Roman|Medium|SemiBold|Semibold|DemiBold|ExtraBold|UltraBold|Black|Heavy|Light|ExtraLight|Thin|Book|MT|PS))+$/i,
        ''
      )
      .replace(/PS(?:BoldItalic|BoldOblique|Bold|Italic|Oblique)?MT$/i, '')
      .replace(/PSMT$/i, '')
      .replace(/MT$/i, '')
      .replace(
        /\s+(?:Bold\s+Italic|Bold\s+Oblique|Semi\s*Bold\s+Italic|Extra\s*Bold\s+Italic|Medium\s+Italic|Light\s+Italic|Bold|Italic|Oblique|Regular|Roman)$/i,
        ''
      )
      .replace(/[-,\s]+$/, '')
      .trim();
    if (cleaned === prev) break;
  }

  const normalizedKey = cleaned.toLowerCase().replace(/[\s_-]+/g, '');
  if (COMPACT_CORE_FAMILY_NAMES[normalizedKey]) {
    return COMPACT_CORE_FAMILY_NAMES[normalizedKey];
  }

  return cleaned || noPrefix;
}

export interface FlatFontFamilyGroup {
  key: string;
  label: string;
  stretchBadge: string | null;
  source: SystemFontEntry['source'];
  canonicalFont: SystemFontEntry;
  faces: SystemFontEntry[];
}

function getStretchKey(font: SystemFontEntry, baseFamilyLabel: string): {
  stretchKey: string;
  stretchBadge: string | null;
} {
  const rawStretch = (font.stretch || '').trim();
  const lowerStretch = rawStretch.toLowerCase();
  if (
    !rawStretch ||
    lowerStretch === 'normal' ||
    lowerStretch === 'regular' ||
    lowerStretch === 'medium'
  ) {
    return { stretchKey: '', stretchBadge: null };
  }
  const alreadyInLabel = baseFamilyLabel.toLowerCase().includes(lowerStretch);
  return {
    stretchKey: lowerStretch,
    stretchBadge: alreadyInLabel ? null : rawStretch,
  };
}

/**
 * Returns the canonical grouping key for a `SystemFontEntry` (collapsing weight/italic faces
 * into one base family while keeping distinct width stretches like Condensed/Narrow separate).
 */
export function getFlatFontFamilyGroupKey(font: SystemFontEntry): string {
  const baseLabel = formatFlatFontFamilyDisplayName(
    font.family || font.displayName || font.postScriptName
  );
  const { stretchKey } = getStretchKey(font, baseLabel);
  return `${font.source}::${baseLabel.toLowerCase()}::${stretchKey}`;
}

function scoreCanonicalRegularFace(font: SystemFontEntry): number {
  const italicPenalty = font.italic ? 10000 : 0;
  const weightDist = Math.abs((font.weight || 400) - 400);
  // Slight preference for exact 400 over 450/350
  return italicPenalty + weightDist * 10 + (font.weight === 400 ? 0 : 1);
}

/**
 * Groups raw per-face `SystemFontEntry[]` into clean base-family rows (custom fonts first,
 * then alphabetical), picking the upright Regular (~400) face as each group's canonical entry.
 */
export function groupFlatSystemFonts(
  fonts: readonly SystemFontEntry[]
): FlatFontFamilyGroup[] {
  const map = new Map<string, FlatFontFamilyGroup>();

  for (const font of fonts) {
    const baseLabel = formatFlatFontFamilyDisplayName(
      font.family || font.displayName || font.postScriptName
    );
    const { stretchKey, stretchBadge } = getStretchKey(font, baseLabel);
    const key = `${font.source}::${baseLabel.toLowerCase()}::${stretchKey}`;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        key,
        label: baseLabel,
        stretchBadge,
        source: font.source,
        canonicalFont: font,
        faces: [font],
      });
    } else {
      existing.faces.push(font);
      if (scoreCanonicalRegularFace(font) < scoreCanonicalRegularFace(existing.canonicalFont)) {
        existing.canonicalFont = font;
      }
      if (!existing.stretchBadge && stretchBadge) {
        existing.stretchBadge = stretchBadge;
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.source !== b.source) return a.source === 'custom' ? -1 : 1;
    const cmp = a.label.localeCompare(b.label);
    if (cmp !== 0) return cmp;
    return (a.stretchBadge || '').localeCompare(b.stretchBadge || '');
  });
}

/**
 * Resolves the best matching face within `faces` for a requested `(desiredBold, desiredItalic)`
 * combination so switching base families preserves Bold and/or Italic seamlessly.
 */
export function resolveFlatFontFaceForStyle(
  faces: readonly SystemFontEntry[],
  desiredBold: boolean,
  desiredItalic: boolean
): SystemFontEntry | null {
  if (faces.length === 0) return null;
  if (faces.length === 1) return faces[0];

  const targetWeight = desiredBold ? 700 : 400;
  let best = faces[0];
  let bestScore = Infinity;

  for (const face of faces) {
    const faceIsBold = (face.weight || 400) >= 600;
    const faceIsItalic = Boolean(face.italic);
    const italicMismatchPenalty = faceIsItalic === desiredItalic ? 0 : 10000;
    const boldMismatchPenalty = faceIsBold === desiredBold ? 0 : 2000;
    const weightDist = Math.abs((face.weight || 400) - targetWeight);
    const score = italicMismatchPenalty + boldMismatchPenalty + weightDist;
    if (score < bestScore) {
      bestScore = score;
      best = face;
    }
  }

  return best;
}

/**
 * Given a chosen `fontId` and the full registry `systemFonts`, resolves the matching Bold/Italic
 * sibling face in the same family group so applying a family choice preserves each line's style.
 */
export function resolveFlatFontVariantInRegistry(
  systemFonts: readonly SystemFontEntry[],
  fontId: string,
  desiredBold: boolean,
  desiredItalic: boolean
): SystemFontEntry | null {
  const chosen = systemFonts.find((f) => f.id === fontId);
  if (!chosen) return null;
  const targetKey = getFlatFontFamilyGroupKey(chosen);
  const siblings = systemFonts.filter((f) => getFlatFontFamilyGroupKey(f) === targetKey);
  return resolveFlatFontFaceForStyle(siblings, desiredBold, desiredItalic) ?? chosen;
}
