import { PdfAnnotation } from '../types/pdf';

/**
 * Centralized hover glow configuration shared across SVG and HTML annotation renderers.
 * Keeps hover glow palette, smooth Gaussian falloff, stroke-thickness scaling, and
 * min/max clamping in a single place without touching snapping, selection chrome, or z-order.
 */
export const HOVER_GLOW_INNER_COLOR = 'rgba(59, 130, 246, 0.68)';
export const HOVER_GLOW_OUTER_COLOR = 'rgba(59, 130, 246, 0.36)';

const HOVER_GLOW_MIN_SPREAD_PX = 4;
const HOVER_GLOW_MAX_SPREAD_PX = 12;
const HOVER_GLOW_MIN_BLUR_STD_DEV_PX = 2;
const HOVER_GLOW_MAX_BLUR_STD_DEV_PX = 5.2;

export interface HoverGlowMetrics {
  effStrokePx: number;
  spreadPx: number;
  innerStrokePx: number;
  outerStrokePx: number;
  capInnerExpandPx: number;
  capOuterExpandPx: number;
  badgeInnerStrokePx: number;
  badgeOuterStrokePx: number;
  svgBlurStdDevPx: number;
  svgFilterPadPx: number;
  cssBoxShadow: string;
}

const round1 = (v: number): number => Math.round(v * 10) / 10;

export function computeHoverGlowMetrics(
  strokeWidthPt: number | undefined,
  scale: number,
  hasVisibleStroke: boolean
): HoverGlowMetrics {
  const effStrokePx = hasVisibleStroke ? Math.max(0, (strokeWidthPt ?? 0) * scale) : 0;
  // Minimum floor keeps borderless / 0px / transparent-stroke items clearly highlighted;
  // linear stroke scaling + upper clamp prevents thick strokes at high zoom from looking muddy.
  const spreadPx = Math.max(
    HOVER_GLOW_MIN_SPREAD_PX,
    Math.min(HOVER_GLOW_MAX_SPREAD_PX, 3.6 + effStrokePx * 0.28)
  );

  const capInnerExpandPx = round1(spreadPx * 0.72);
  const capOuterExpandPx = round1(spreadPx * 1.55);
  const innerStrokePx = round1(effStrokePx + capInnerExpandPx);
  const outerStrokePx = round1(effStrokePx + capOuterExpandPx);
  const badgeInnerStrokePx = round1(1 + capInnerExpandPx);
  const badgeOuterStrokePx = round1(1 + capOuterExpandPx);

  const svgBlurStdDevPx = round1(
    Math.max(
      HOVER_GLOW_MIN_BLUR_STD_DEV_PX,
      Math.min(HOVER_GLOW_MAX_BLUR_STD_DEV_PX, spreadPx * 0.48)
    )
  );
  const svgFilterPadPx = Math.ceil(svgBlurStdDevPx * 4 + spreadPx * 2 + 24);

  const innerBlurPx = round1(Math.max(2.5, spreadPx * 0.65));
  const innerSpreadPx = round1(Math.max(1, spreadPx * 0.22));
  const outerBlurPx = round1(Math.max(6, spreadPx * 1.65));
  const outerSpreadPx = round1(Math.max(2, spreadPx * 0.45));

  return {
    effStrokePx,
    spreadPx,
    innerStrokePx,
    outerStrokePx,
    capInnerExpandPx,
    capOuterExpandPx,
    badgeInnerStrokePx,
    badgeOuterStrokePx,
    svgBlurStdDevPx,
    svgFilterPadPx,
    cssBoxShadow: `0 0 ${innerBlurPx}px ${innerSpreadPx}px ${HOVER_GLOW_INNER_COLOR}, 0 0 ${outerBlurPx}px ${outerSpreadPx}px ${HOVER_GLOW_OUTER_COLOR}`,
  };
}

export function getSvgHoverGlowStrokeProps(metrics: HoverGlowMetrics) {
  return {
    outer: {
      fill: 'none' as const,
      stroke: HOVER_GLOW_OUTER_COLOR,
      strokeWidth: metrics.outerStrokePx,
    },
    inner: {
      fill: 'none' as const,
      stroke: HOVER_GLOW_INNER_COLOR,
      strokeWidth: metrics.innerStrokePx,
    },
  };
}

export function isSvgHoverGlowAnnotation(type: PdfAnnotation['type']): boolean {
  return (
    type === 'line' ||
    type === 'arrow' ||
    type === 'distance' ||
    type === 'rect' ||
    type === 'oval' ||
    type === 'cloud' ||
    type === 'highlight' ||
    type === 'area-highlight' ||
    type === 'checkmark' ||
    type === 'ink' ||
    type === 'callout'
  );
}

export function getAnnotationHoverGlowMetrics(
  annot: PdfAnnotation,
  scale: number,
  target: 'svg' | 'html'
): HoverGlowMetrics {
  const opacity = annot.style.opacity ?? 1;
  const borderOp = (annot.style.borderOpacity ?? 1) * opacity;
  const hasNamedStroke = Boolean(
    annot.style.strokeColor && annot.style.strokeColor !== 'transparent'
  );
  const swPt = annot.style.strokeWidth;
  const swPx = (swPt ?? 2) * scale;

  if (target === 'svg') {
    switch (annot.type) {
      case 'highlight':
      case 'area-highlight':
        return computeHoverGlowMetrics(0, scale, false);
      case 'rect':
      case 'oval':
      case 'cloud':
        return computeHoverGlowMetrics(
          swPt,
          scale,
          borderOp > 0 && swPx > 0 && hasNamedStroke
        );
      case 'line':
      case 'arrow':
      case 'distance': {
        const linearSwPt = swPt ?? 2;
        return computeHoverGlowMetrics(linearSwPt, scale, borderOp > 0 && linearSwPt > 0);
      }
      case 'callout': {
        const calloutSwPt = swPt ?? 1.5;
        return computeHoverGlowMetrics(calloutSwPt, scale, borderOp > 0 && calloutSwPt > 0);
      }
      case 'checkmark': {
        const effChkSwPx = Math.max(1.8 * scale, swPx);
        return computeHoverGlowMetrics(
          effChkSwPx / Math.max(0.1, scale),
          scale,
          borderOp > 0
        );
      }
      case 'ink':
        return computeHoverGlowMetrics(
          swPt ?? 2,
          scale,
          borderOp > 0 && swPx > 0
        );
      default:
        return computeHoverGlowMetrics(0, scale, false);
    }
  }

  const hasVisibleHtmlBorder =
    hasNamedStroke && borderOp > 0 && (swPt ?? 0) > 0;
  const scalesWithBorder =
    annot.type === 'textbox' ||
    annot.type === 'callout' ||
    annot.type === 'typewriter' ||
    annot.type === 'form-textfield' ||
    annot.type === 'form-checkbox' ||
    annot.type === 'form-radio' ||
    annot.type === 'form-dropdown' ||
    annot.type === 'form-listbox' ||
    annot.type === 'form-button' ||
    annot.type === 'image-stamp';

  return computeHoverGlowMetrics(
    swPt,
    scale,
    hasVisibleHtmlBorder && scalesWithBorder
  );
}
