import { getDesktopBridge, type SystemFontEntry } from './desktopBridge';
import { clearTypewriterCapHeightCache } from './typewriterLayout';

const registeredCustomFontFamiliesById = new Map<string, string>();
const registeredCustomFontFamilyNames = new Set<string>();
const loadedCharsByFontId = new Map<string, Set<string>>();
const loadedFontFacesByFontId = new Map<string, FontFace[]>();
const inFlightCustomFontLoads = new Map<
  string,
  { promise: Promise<string | null>; targetChars: Set<string> }
>();

const BASE_FONT_PREVIEW_SAMPLE =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 .,;:!?-_()[]{}"\'/@#$%^&*+=<>~`|\\';

const BASE_FONT_PREVIEW_CHARS = Array.from(BASE_FONT_PREVIEW_SAMPLE);

function collectSampleChars(extraText: string): string[] {
  if (!extraText) return [];
  const normalized = extraText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').normalize('NFC');
  const out: string[] = [];
  for (const ch of Array.from(normalized)) {
    if (ch === '\n' || ch === '\t') continue;
    const code = ch.codePointAt(0);
    if (code !== undefined && (code < 0x20 || code === 0x7f)) continue;
    out.push(ch);
  }
  return out;
}

export function getRegisteredCustomFontCssFamily(
  fontId: string | null | undefined
): string | null {
  if (!fontId) return null;
  return registeredCustomFontFamiliesById.get(fontId) ?? null;
}

export function isCustomFontFamilyRegistered(family: string | null | undefined): boolean {
  if (!family) return false;
  return registeredCustomFontFamilyNames.has(family.trim().toLowerCase());
}

export function isCustomFontFaceLoadedWithText(
  fontId: string | null | undefined,
  extraText = ''
): boolean {
  if (!fontId || !registeredCustomFontFamiliesById.has(fontId)) return false;
  const loaded = loadedCharsByFontId.get(fontId);
  if (!loaded) return false;
  if (!extraText) return true;
  for (const ch of collectSampleChars(extraText)) {
    if (!loaded.has(ch)) return false;
  }
  return true;
}

/**
 * Registers a browser @font-face for a loaded desktop font (especially user-imported .ttf/.otf files)
 * under both its Flat Edit CSS handle (`HezFlatFont_<id>`) and its family / displayName so both
 * Edit Flat PDF and regular Typewriter/Textbox/Callout annotations preview accurately on screen.
 * Merges any newly supplied Unicode `extraText` characters into the loaded subset and invalidates
 * cached typewriter cap-height metrics whenever a face is added/updated.
 */
export async function registerCustomFlatEditFontFace(
  font: SystemFontEntry,
  extraText = ''
): Promise<string | null> {
  if (typeof window === 'undefined' || typeof FontFace === 'undefined' || !document?.fonts) {
    return null;
  }

  const incomingChars = collectSampleChars(extraText);
  const existing = registeredCustomFontFamiliesById.get(font.id);
  const prevLoadedChars = loadedCharsByFontId.get(font.id);
  if (existing && prevLoadedChars) {
    const hasMissing = incomingChars.some((ch) => !prevLoadedChars.has(ch));
    if (!hasMissing) return existing;
  }

  const inflight = inFlightCustomFontLoads.get(font.id);
  if (inflight) {
    const coveredByInflight = incomingChars.every((ch) => inflight.targetChars.has(ch));
    if (coveredByInflight) {
      return inflight.promise;
    }
    await inflight.promise;
    // Re-check after awaiting previous load
    const afterExisting = registeredCustomFontFamiliesById.get(font.id);
    const afterChars = loadedCharsByFontId.get(font.id);
    if (afterExisting && afterChars && incomingChars.every((ch) => afterChars.has(ch))) {
      return afterExisting;
    }
  }

  const desktop = getDesktopBridge();
  if (!desktop?.flatEditGetSubsetFontBytes) return null;

  const mergedCharSet = new Set<string>(BASE_FONT_PREVIEW_CHARS);
  const currentLoaded = loadedCharsByFontId.get(font.id);
  if (currentLoaded) {
    for (const ch of currentLoaded) mergedCharSet.add(ch);
  }
  for (const ch of incomingChars) {
    mergedCharSet.add(ch);
  }

  const safeCssName = `HezFlatFont_${font.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const sampleText = Array.from(mergedCharSet).join('');

  const loadPromise = desktop
    .flatEditGetSubsetFontBytes(font.id, sampleText)
    .then(async (bytes) => {
      if (!bytes || bytes.byteLength === 0) return null;
      const descriptors: FontFaceDescriptors = {
        weight: font.weight >= 600 ? '700' : '400',
        style: font.italic ? 'italic' : 'normal',
      };

      const addedFaces: FontFace[] = [];
      const addFace = async (cssFamilyName: string) => {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const face = new FontFace(cssFamilyName, copy.buffer, descriptors);
        await face.load();
        document.fonts.add(face);
        addedFaces.push(face);
      };

      await addFace(safeCssName);

      // For user-imported .ttf/.otf files not installed in the OS, also register under the font's
      // real family & displayName so regular Typewriter/Textbox/Callout annotations render with it.
      if (font.source === 'custom') {
        const aliasNames = new Set<string>();
        if (font.family && font.family.trim()) aliasNames.add(font.family.trim());
        if (font.displayName && font.displayName.trim()) aliasNames.add(font.displayName.trim());
        for (const alias of aliasNames) {
          try {
            await addFace(alias);
            registeredCustomFontFamilyNames.add(alias.toLowerCase());
          } catch {
            // ignore alias registration failures
          }
        }
      }

      // Remove any previously registered older subset faces for this fontId once replacements are active
      const prevFaces = loadedFontFacesByFontId.get(font.id);
      if (prevFaces) {
        for (const oldFace of prevFaces) {
          try {
            document.fonts.delete(oldFace);
          } catch {
            // ignore deletion errors
          }
        }
      }
      loadedFontFacesByFontId.set(font.id, addedFaces);
      loadedCharsByFontId.set(font.id, mergedCharSet);
      registeredCustomFontFamiliesById.set(font.id, safeCssName);
      clearTypewriterCapHeightCache();

      return safeCssName;
    })
    .catch((err) => {
      console.warn('[HezPDF] registerCustomFlatEditFontFace skipped:', err);
      return null;
    })
    .finally(() => {
      const current = inFlightCustomFontLoads.get(font.id);
      if (current && current.promise === loadPromise) {
        inFlightCustomFontLoads.delete(font.id);
      }
    });

  inFlightCustomFontLoads.set(font.id, { promise: loadPromise, targetChars: mergedCharSet });
  return loadPromise;
}

/**
 * Registers all style variants (Regular / Bold / Italic / BoldItalic) for a custom font family
 * with any non-ASCII characters present in annotations. Returns true if at least one face was
 * newly loaded or expanded.
 */
export async function registerCustomFontFamilyVariants(
  entries: readonly SystemFontEntry[],
  extraText = ''
): Promise<boolean> {
  if (!entries || entries.length === 0) return false;
  const deduped = new Map<string, SystemFontEntry>();
  for (const entry of entries) {
    if (entry && entry.id && !deduped.has(entry.id)) {
      deduped.set(entry.id, entry);
    }
  }
  const toLoad = Array.from(deduped.values()).filter(
    (entry) => !isCustomFontFaceLoadedWithText(entry.id, extraText)
  );
  if (toLoad.length === 0) return false;
  const results = await Promise.all(
    toLoad.map((entry) => registerCustomFlatEditFontFace(entry, extraText))
  );
  return results.some(Boolean);
}
