import { getDesktopBridge, type SystemFontEntry } from './desktopBridge';

const registeredCustomFontFamiliesById = new Map<string, string>();
const registeredCustomFontFamilyNames = new Set<string>();
const inFlightCustomFontLoads = new Map<string, Promise<string | null>>();

const BASE_FONT_PREVIEW_SAMPLE =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 .,;:!?-_()[]{}"\'/@#$%^&*+=<>~`|\\';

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

/**
 * Registers a browser @font-face for a loaded desktop font (especially user-imported .ttf/.otf files)
 * under both its Flat Edit CSS handle (`HezFlatFont_<id>`) and its family / displayName so both
 * Edit Flat PDF and regular Typewriter/Textbox/Callout annotations preview accurately on screen.
 */
export async function registerCustomFlatEditFontFace(
  font: SystemFontEntry,
  extraText = ''
): Promise<string | null> {
  if (typeof window === 'undefined' || typeof FontFace === 'undefined' || !document?.fonts) {
    return null;
  }
  const existing = registeredCustomFontFamiliesById.get(font.id);
  if (existing && !extraText) return existing;

  const inflight = inFlightCustomFontLoads.get(font.id);
  if (inflight) return inflight;

  const desktop = getDesktopBridge();
  if (!desktop?.flatEditGetSubsetFontBytes) return null;

  const safeCssName = `HezFlatFont_${font.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const sampleText = extraText ? `${BASE_FONT_PREVIEW_SAMPLE}${extraText}` : BASE_FONT_PREVIEW_SAMPLE;

  const loadPromise = desktop
    .flatEditGetSubsetFontBytes(font.id, sampleText)
    .then(async (bytes) => {
      if (!bytes || bytes.byteLength === 0) return null;
      const descriptors: FontFaceDescriptors = {
        weight: font.weight >= 600 ? '700' : '400',
        style: font.italic ? 'italic' : 'normal',
      };

      const addFace = async (cssFamilyName: string) => {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const face = new FontFace(cssFamilyName, copy.buffer, descriptors);
        await face.load();
        document.fonts.add(face);
      };

      await addFace(safeCssName);
      registeredCustomFontFamiliesById.set(font.id, safeCssName);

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

      return safeCssName;
    })
    .catch((err) => {
      console.warn('[HezPDF] registerCustomFlatEditFontFace skipped:', err);
      return null;
    })
    .finally(() => {
      inFlightCustomFontLoads.delete(font.id);
    });

  inFlightCustomFontLoads.set(font.id, loadPromise);
  return loadPromise;
}
