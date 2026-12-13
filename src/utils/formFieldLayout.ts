import { FormCheckMarkStyle, PdfAnnotation } from '../types/pdf';
import { measureTextWidthPt } from './formFieldFit';

const DROPDOWN_AUTO_WIDTH_STYLE_KEYS = new Set<string>([
  'fontSize',
  'fontFamily',
  'fontWeight',
  'fontStyle',
  'strokeWidth',
  'strokeColor',
  'borderOpacity',
  'formBorderStyle',
  'lineStyle',
]);

/**
 * Computes the auto-fitted width and anchored X coordinate (normalized 0..1)
 * for a `form-dropdown` field based on its option labels, current text, font,
 * border width, and dropdown chevron reserve.
 */
export function computeDropdownAutoWidthPt(
  annot: PdfAnnotation,
  pageWidthPt: number
): { x: number; width: number } {
  const safePageW = Math.max(1, Number.isFinite(pageWidthPt) && pageWidthPt > 0 ? pageWidthPt : 612);
  const rawFontSize = Number(annot.style.fontSize);
  const fontSize = Number.isFinite(rawFontSize) && rawFontSize > 0 ? rawFontSize : 12;
  const fontFamily = annot.style.fontFamily;
  const fontWeight = annot.style.fontWeight;
  const fontStyle = annot.style.fontStyle;

  let maxLabelWidthPt = 0;
  const options = annot.formField?.options ?? [];
  for (const opt of options) {
    const label = opt?.label ?? '';
    if (!label) continue;
    const measured = measureTextWidthPt(label, fontSize, fontFamily, fontWeight, fontStyle);
    if (measured > maxLabelWidthPt) maxLabelWidthPt = measured;
  }

  const currentText = annot.text ?? '';
  if (currentText.trim().length > 0) {
    const measured = measureTextWidthPt(currentText, fontSize, fontFamily, fontWeight, fontStyle);
    if (measured > maxLabelWidthPt) maxLabelWidthPt = measured;
  }

  const resolvedBorderW = annot.formField?.borderWidth ?? annot.style.strokeWidth ?? 0;
  const resolvedBorderStyle = annot.formField?.borderStyle ?? annot.style.formBorderStyle;
  const hasBorder =
    Boolean(annot.style.strokeColor) &&
    annot.style.strokeColor !== 'transparent' &&
    resolvedBorderW > 0 &&
    (annot.style.borderOpacity ?? 1) > 0 &&
    resolvedBorderStyle !== 'underline';
  const borderTotalPt = hasBorder ? 2 * resolvedBorderW : 0;

  // Horizontal padding (2 pt × 2) + borders + dropdown chevron reserve
  const horizontalPadPt = 4;
  const chevronReservePt = Math.max(16, fontSize * 1.4);
  const rawWidthPt = Math.ceil(maxLabelWidthPt + horizontalPadPt + borderTotalPt + chevronReservePt);

  const minWidthPt = Math.min(80, safePageW);
  let newWidthPt = Math.max(minWidthPt, Math.min(safePageW, rawWidthPt));

  const curXPt = (annot.x || 0) * safePageW;
  const curWPt = (annot.width || 0) * safePageW;
  const align = annot.textAlign || annot.style.textAlign || 'left';

  let newXPt: number;
  if (align === 'right') {
    const rightEdgePt = curXPt + curWPt;
    newXPt = rightEdgePt - newWidthPt;
    if (newXPt < 0) {
      newXPt = 0;
      newWidthPt = Math.min(newWidthPt, safePageW);
    }
    if (newXPt + newWidthPt > safePageW) {
      newXPt = Math.max(0, safePageW - newWidthPt);
    }
  } else if (align === 'center') {
    const centerXPt = curXPt + curWPt / 2;
    newXPt = Math.max(0, Math.min(safePageW - newWidthPt, centerXPt - newWidthPt / 2));
  } else {
    newXPt = Math.max(0, Math.min(safePageW - minWidthPt, curXPt));
    const maxAvailW = Math.max(minWidthPt, safePageW - newXPt);
    newWidthPt = Math.min(newWidthPt, maxAvailW);
  }

  return {
    x: newXPt / safePageW,
    width: newWidthPt / safePageW,
  };
}

export function shouldRecomputeDropdownAutoWidthOnStyleKeys(styleKeys: string[]): boolean {
  return styleKeys.some((k) => DROPDOWN_AUTO_WIDTH_STYLE_KEYS.has(k));
}

export function shouldRecomputeDropdownAutoWidthOnPatch(
  target: PdfAnnotation,
  patch: Partial<PdfAnnotation>
): boolean {
  if (target.type !== 'form-dropdown') return false;
  if (patch.width !== undefined) return false;

  const effectiveAutoWidth =
    patch.formField?.autoWidth !== undefined
      ? patch.formField.autoWidth
      : target.formField?.autoWidth;
  if (effectiveAutoWidth !== true) return false;

  if (patch.formField) {
    if (patch.formField.options !== undefined) return true;
    if (patch.formField.borderWidth !== undefined) return true;
    if (patch.formField.borderStyle !== undefined) return true;
    if (patch.formField.autoWidth === true && target.formField?.autoWidth !== true) return true;
  }

  if (patch.text !== undefined && patch.text !== target.text) {
    return true;
  }

  if (patch.style) {
    const changedKeys = (Object.keys(patch.style) as Array<keyof PdfAnnotation['style']>).filter(
      (k) => patch.style![k] !== target.style[k]
    );
    if (shouldRecomputeDropdownAutoWidthOnStyleKeys(changedKeys as string[])) {
      return true;
    }
  }

  return false;
}

/**
 * Computes inner box dimension after subtracting visible 4-sided border thickness.
 */
export function computeInnerBoxSize(
  width: number,
  height: number,
  effectiveBorderWidth: number,
  minSize = 4
): number {
  return Math.max(minSize, Math.min(width, height) - 2 * Math.max(0, effectiveBorderWidth));
}

/**
 * Acrobat / Foxit / PDFium matched mark-to-inner-box ratio:
 * - Checkboxes: ~76% across all 6 mark styles
 * - Radio buttons: ~58% for circle dot (~0.29r), ~68% for non-circle marks so corners clear circular border
 */
export function getCheckboxRadioMarkRatio(
  isRadio: boolean,
  markStyle: FormCheckMarkStyle
): number {
  if (!isRadio) return 0.76;
  return markStyle === 'circle' ? 0.58 : 0.68;
}
