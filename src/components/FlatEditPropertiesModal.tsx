import React, { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Image as ImageIcon, Info, Shapes, Type, X } from 'lucide-react';
import type { FlatBoundsNorm, FlatTextLineObject } from '../utils/desktopBridge';
import type { PersistedFlatJoinedParagraph } from '../types/pdf';
import {
  buildWysiwygCssFontFamily,
  type FlatEditableItem,
} from './FlatPdfEditOverlay';
import { formatFlatFontFamilyDisplayName } from '../utils/flatEditFonts';
import {
  buildSmartJoinedTextFromFlatLines,
  computeMedianFlatLineStepPt,
  sortFlatTextLinesTopToBottom,
} from '../utils/flatEditConversion';
import {
  computeFlatCssLetterSpacingPx,
  computeFlatInlineHorizontalLayout,
  computeFlatInlineTopPx,
  computeFlatPreviewScaleX,
  measureFlatCssFontMetrics,
  measureFlatHorizontalInkMetrics,
  measureTrackedTextVisualWidthPx,
} from '../utils/flatEditLayout';
import {
  ensureEmbeddedFlatFontLoaded,
  getEmbeddedFlatFontsVersion,
  getLoadedEmbeddedFlatFontFamily,
  subscribeEmbeddedFlatFonts,
} from '../utils/flatEditEmbeddedFonts';

export interface FlatEditPropertiesModalPayload {
  docKey?: string;
  docRevision?: number;
  pageNumber: number;
  pageWidthPt: number;
  pageHeightPt: number;
  widthPx: number;
  heightPx: number;
  scale: number;
  hitItem: FlatEditableItem;
  selectedObjects: FlatEditableItem[];
  persistedParagraph: PersistedFlatJoinedParagraph | null;
}

interface FlatEditPropertiesModalProps {
  payload: FlatEditPropertiesModalPayload;
  zIndex: number;
  bringToFront: () => void;
  onClose: () => void;
}

function fmtNum(val: number | null | undefined, digits = 2): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
  return Number(val.toFixed(digits)).toString();
}

function formatBoundsNormAndPt(
  b: FlatBoundsNorm,
  pageWidthPt: number,
  pageHeightPt: number
): { normStr: string; ptStr: string } {
  const normStr = `x=${fmtNum(b.x, 4)}, y=${fmtNum(b.y, 4)}, w=${fmtNum(b.width, 4)}, h=${fmtNum(b.height, 4)}`;
  const ptStr = `x=${fmtNum(b.x * pageWidthPt, 1)}pt, y=${fmtNum(b.y * pageHeightPt, 1)}pt, w=${fmtNum(
    b.width * pageWidthPt,
    1
  )}pt, h=${fmtNum(b.height * pageHeightPt, 1)}pt`;
  return { normStr, ptStr };
}

function computeUnionBounds(items: FlatEditableItem[]): FlatBoundsNorm | null {
  if (items.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const it of items) {
    minX = Math.min(minX, it.boundsNorm.x);
    minY = Math.min(minY, it.boundsNorm.y);
    maxX = Math.max(maxX, it.boundsNorm.x + it.boundsNorm.width);
    maxY = Math.max(maxY, it.boundsNorm.y + it.boundsNorm.height);
  }
  if (!Number.isFinite(minX)) return null;
  return {
    x: Math.max(0, Math.min(1, minX)),
    y: Math.max(0, Math.min(1, minY)),
    width: Math.max(0, Math.min(1 - Math.max(0, minX), maxX - minX)),
    height: Math.max(0, Math.min(1 - Math.max(0, minY), maxY - minY)),
  };
}

export const FlatEditPropertiesModal: React.FC<FlatEditPropertiesModalProps> = ({
  payload,
  zIndex,
  bringToFront,
  onClose,
}) => {
  const [copied, setCopied] = useState(false);
  const [embeddedFontVersion, setEmbeddedFontVersion] = useState<number>(() =>
    getEmbeddedFlatFontsVersion()
  );

  useEffect(() => {
    return subscribeEmbeddedFlatFonts(() => {
      setEmbeddedFontVersion((v) => v + 1);
    });
  }, []);

  useEffect(() => {
    const { docKey, docRevision, pageNumber, hitItem, selectedObjects, persistedParagraph } =
      payload;
    if (!docKey) return;
    const textItems = selectedObjects.filter(
      (o): o is Extract<FlatEditableItem, { kind: 'text' }> => o.kind === 'text'
    );
    const isParagraphTarget =
      textItems.length >= 2 &&
      selectedObjects.length === textItems.length &&
      (persistedParagraph !== null || hitItem.kind === 'text');
    const primaryLine = isParagraphTarget
      ? sortFlatTextLinesTopToBottom(textItems.map((t) => t.line))[0] ?? null
      : hitItem.kind === 'text'
      ? hitItem.line
      : null;
    if (!primaryLine || !primaryLine.isEmbedded) return;
    const objectPath = primaryLine.objectPaths[0];
    if (!objectPath || objectPath.length === 0) return;
    void ensureEmbeddedFlatFontLoaded({
      docKey,
      docRevision: docRevision ?? 0,
      pageIndex: pageNumber - 1,
      objectPath,
      fontKey: primaryLine.fontKey,
      rawFontName: primaryLine.rawFontName,
      isBold: primaryLine.isBold,
      isItalic: primaryLine.isItalic,
      isEmbedded: primaryLine.isEmbedded,
    });
  }, [payload]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const computed = useMemo(() => {
    const {
      pageNumber,
      pageWidthPt,
      pageHeightPt,
      widthPx,
      heightPx,
      scale,
      hitItem,
      selectedObjects,
      persistedParagraph,
    } = payload;

    const textItems = selectedObjects.filter(
      (o): o is Extract<FlatEditableItem, { kind: 'text' }> => o.kind === 'text'
    );
    const isParagraphTarget =
      textItems.length >= 2 &&
      selectedObjects.length === textItems.length &&
      (persistedParagraph !== null || hitItem.kind === 'text');
    const sortedLines: FlatTextLineObject[] = isParagraphTarget
      ? sortFlatTextLinesTopToBottom(textItems.map((t) => t.line))
      : hitItem.kind === 'text'
      ? [hitItem.line]
      : [];

    const primaryLine = sortedLines[0] ?? (hitItem.kind === 'text' ? hitItem.line : null);
    const totalObjectPathsCount = isParagraphTarget
      ? sortedLines.reduce((acc, l) => acc + l.objectPaths.length, 0)
      : hitItem.objectPaths.length;

    const effectiveBoundsNorm: FlatBoundsNorm = isParagraphTarget
      ? persistedParagraph?.unionBoundsNorm ??
        computeUnionBounds(textItems) ??
        hitItem.boundsNorm
      : hitItem.boundsNorm;

    const boundsFormatted = formatBoundsNormAndPt(effectiveBoundsNorm, pageWidthPt, pageHeightPt);

    let webViewLayout: {
      mode: 'single-line' | 'paragraph';
      cssFontFamily: string;
      embeddedWebViewFontLoaded: boolean;
      embeddedCssFamily: string | null;
      fontKerning: 'none';
      fontVariantLigatures: 'none';
      previewScaleX: number;
      fontSizePx: number;
      lineHeightPx: number;
      lsbPx: number;
      rsbPx: number;
      leadingSpacePx: number;
      finalLeftPx: number;
      finalTopPx: number;
      finalWidthPx: number;
      origWidthPx: number;
      layoutLeftPx: number;
      layoutWidthPx: number;
      cssLetterSpacingPx: number;
      align: 'left' | 'center' | 'right';
    } | null = null;

    if (primaryLine) {
      const safeScale = Math.max(0.01, scale);
      if (isParagraphTarget && sortedLines.length >= 2) {
        const paraUnion = computeUnionBounds(textItems) ?? effectiveBoundsNorm;
        const align = persistedParagraph?.align ?? primaryLine.detectedAlign;
        const origLeftPx = paraUnion.x * widthPx;
        const origTopPx = paraUnion.y * heightPx;
        const persistedWidthPx =
          persistedParagraph &&
          Number.isFinite(persistedParagraph.maxWidthPt) &&
          persistedParagraph.maxWidthPt >= 24
            ? persistedParagraph.maxWidthPt * safeScale
            : 0;
        const origWidthPx = Math.max(24, Math.max(paraUnion.width * widthPx, persistedWidthPx));
        const fontSizePt = Math.max(6, Math.min(144, primaryLine.fontSizePt || 12));
        const fontSizePx = Math.max(6, fontSizePt * safeScale);
        const medianStepPt = computeMedianFlatLineStepPt(sortedLines, pageHeightPt);
        const lineHeightPt =
          persistedParagraph &&
          Number.isFinite(persistedParagraph.lineHeightPt) &&
          persistedParagraph.lineHeightPt >= 6
            ? persistedParagraph.lineHeightPt
            : medianStepPt ?? Math.max(8, fontSizePt * 1.25);
        const lineHeightPx = Math.max(fontSizePx * 0.9, lineHeightPt * safeScale);
        const displayFontFamily = formatFlatFontFamilyDisplayName(
          primaryLine.fontName || primaryLine.rawFontName
        );
        const embeddedCssFamily =
          primaryLine.isEmbedded && payload.docKey
            ? getLoadedEmbeddedFlatFontFamily({
                docKey: payload.docKey,
                docRevision: payload.docRevision ?? 0,
                pageIndex: pageNumber - 1,
                fontKey: primaryLine.fontKey,
                rawFontName: primaryLine.rawFontName,
                isBold: primaryLine.isBold,
                isItalic: primaryLine.isItalic,
              })
            : null;
        const cssFontFamily = buildWysiwygCssFontFamily(
          displayFontFamily,
          null,
          embeddedCssFamily
        );
        const fontWeight = primaryLine.isBold ? 700 : 400;
        const fontStyle = primaryLine.isItalic ? 'italic' : 'normal';
        const cssFontSpec = `${fontStyle} ${fontWeight} ${fontSizePx}px ${cssFontFamily}`;
        const firstTrackingPt =
          typeof primaryLine.letterSpacingPt === 'number' &&
          Number.isFinite(primaryLine.letterSpacingPt)
            ? primaryLine.letterSpacingPt
            : 0;
        const letterSpacingPx = firstTrackingPt * safeScale;
        const fontMetrics = measureFlatCssFontMetrics(cssFontSpec, fontSizePx);
        const visualLinesText = sortedLines.map((l) => l.text).join('\n');
        const inkMetrics = measureFlatHorizontalInkMetrics(
          visualLinesText,
          cssFontSpec,
          fontSizePx,
          align
        );
        const metricTolerancePx = Math.max(6, fontSizePx * 0.35);

        let bestLine = sortedLines[0];
        for (const l of sortedLines) {
          if (l.text.trim().length > bestLine.text.trim().length) bestLine = l;
        }
        const bestOrigW = bestLine.boundsNorm.width * widthPx;
        const bestLineTrackingPx =
          typeof bestLine.letterSpacingPt === 'number' && Number.isFinite(bestLine.letterSpacingPt)
            ? bestLine.letterSpacingPt * safeScale
            : 0;
        const previewScaleX = computeFlatPreviewScaleX({
          originalText: bestLine.text,
          origWidthPx: bestOrigW,
          cssFontSpec,
          letterSpacingPx: bestLineTrackingPx,
          availableVisualWidthPx: origWidthPx + metricTolerancePx,
        });
        const cssLetterSpacingPx = computeFlatCssLetterSpacingPx(letterSpacingPx, previewScaleX);
        const leftCompPx =
          align === 'left' ? (inkMetrics.lsbPx + inkMetrics.leadingSpacePx) * previewScaleX : 0;
        const rightCompPx =
          align === 'right'
            ? (inkMetrics.rsbPx + Math.max(0, cssLetterSpacingPx)) * previewScaleX
            : 0;
        const desiredVisualWidthPx = origWidthPx + leftCompPx + rightCompPx + metricTolerancePx;
        const finalTopPx = computeFlatInlineTopPx({
          baselineYNorm: primaryLine.baselineYNorm,
          origTopPx,
          heightPx,
          lineHeightPx,
          metrics: fontMetrics,
        });
        const horiz = computeFlatInlineHorizontalLayout({
          origLeftPx,
          origWidthPx,
          pageWidthPx: widthPx,
          align,
          fontSizePx,
          leftSideBearingPx: fontMetrics.leftSideBearingPx,
          inkMetrics,
          previewScaleX,
          cssLetterSpacingPx,
          desiredVisualWidthPx,
        });
        webViewLayout = {
          mode: 'paragraph',
          cssFontFamily,
          embeddedWebViewFontLoaded: Boolean(embeddedCssFamily),
          embeddedCssFamily,
          fontKerning: 'none',
          fontVariantLigatures: 'none',
          previewScaleX,
          fontSizePx,
          lineHeightPx,
          lsbPx: inkMetrics.lsbPx,
          rsbPx: inkMetrics.rsbPx,
          leadingSpacePx: inkMetrics.leadingSpacePx,
          finalLeftPx: horiz.finalLeftPx,
          finalTopPx,
          finalWidthPx: horiz.finalWidthPx,
          origWidthPx,
          layoutLeftPx: horiz.layoutLeftPx,
          layoutWidthPx: horiz.layoutWidthPx,
          cssLetterSpacingPx,
          align,
        };
      } else {
        const line = primaryLine;
        const origPdfWidthPx = Math.max(12, line.boundsNorm.width * widthPx);
        const customBoxWidthPx =
          persistedParagraph &&
          Number.isFinite(persistedParagraph.maxWidthPt) &&
          persistedParagraph.maxWidthPt > 0
            ? persistedParagraph.maxWidthPt * safeScale
            : 0;
        const hasWiderCustomBox = customBoxWidthPx > origPdfWidthPx + 2;
        const anchorLeftPx = hasWiderCustomBox
          ? persistedParagraph!.unionBoundsNorm.x * widthPx
          : line.boundsNorm.x * widthPx;
        const origTopPx = line.boundsNorm.y * heightPx;
        const origWidthPx = hasWiderCustomBox ? customBoxWidthPx : origPdfWidthPx;
        const fontSizePx = Math.max(6, line.fontSizePt * safeScale);
        const lineHeightPx = Math.max(fontSizePx * 1.15, line.boundsNorm.height * heightPx);
        const embeddedCssFamily =
          line.isEmbedded && payload.docKey
            ? getLoadedEmbeddedFlatFontFamily({
                docKey: payload.docKey,
                docRevision: payload.docRevision ?? 0,
                pageIndex: pageNumber - 1,
                fontKey: line.fontKey,
                rawFontName: line.rawFontName,
                isBold: line.isBold,
                isItalic: line.isItalic,
              })
            : null;
        const cssFontFamily = buildWysiwygCssFontFamily(
          line.fontName || line.rawFontName,
          null,
          embeddedCssFamily
        );
        const fontWeight = line.isBold ? 700 : 400;
        const fontStyle = line.isItalic ? 'italic' : 'normal';
        const cssFontSpec = `${fontStyle} ${fontWeight} ${fontSizePx}px ${cssFontFamily}`;
        const letterSpacingPx =
          typeof line.letterSpacingPt === 'number' && Number.isFinite(line.letterSpacingPt)
            ? line.letterSpacingPt * safeScale
            : 0;
        const align = persistedParagraph?.align ?? line.detectedAlign;
        const fontMetrics = measureFlatCssFontMetrics(cssFontSpec, fontSizePx);
        const inkMetrics = measureFlatHorizontalInkMetrics(
          line.text,
          cssFontSpec,
          fontSizePx,
          align
        );
        const metricTolerancePx = Math.max(6, fontSizePx * 0.35);
        const previewScaleX = computeFlatPreviewScaleX({
          originalText: line.text,
          origWidthPx: origPdfWidthPx,
          cssFontSpec,
          letterSpacingPx,
          availableVisualWidthPx: origWidthPx + metricTolerancePx,
        });
        const cssLetterSpacingPx = computeFlatCssLetterSpacingPx(letterSpacingPx, previewScaleX);
        const leftCompPx =
          align === 'left' ? (inkMetrics.lsbPx + inkMetrics.leadingSpacePx) * previewScaleX : 0;
        const rightCompPx =
          align === 'right'
            ? (inkMetrics.rsbPx + Math.max(0, cssLetterSpacingPx)) * previewScaleX
            : 0;
        const baseFixedVisualWidthPx = origWidthPx + leftCompPx + rightCompPx + metricTolerancePx;
        const origMeasuredWithTrailingTrackingPx =
          measureTrackedTextVisualWidthPx(line.text, cssFontSpec, previewScaleX, letterSpacingPx) +
          Math.max(0, cssLetterSpacingPx) * previewScaleX;
        const desiredVisualWidthPx = Math.max(
          baseFixedVisualWidthPx,
          origMeasuredWithTrailingTrackingPx + leftCompPx + rightCompPx + 2
        );
        const finalTopPx = computeFlatInlineTopPx({
          baselineYNorm: line.baselineYNorm,
          origTopPx,
          heightPx,
          lineHeightPx,
          metrics: fontMetrics,
        });
        const horiz = computeFlatInlineHorizontalLayout({
          origLeftPx: anchorLeftPx,
          origWidthPx,
          pageWidthPx: widthPx,
          align,
          fontSizePx,
          leftSideBearingPx: fontMetrics.leftSideBearingPx,
          inkMetrics,
          previewScaleX,
          cssLetterSpacingPx,
          desiredVisualWidthPx,
        });
        webViewLayout = {
          mode: 'single-line',
          cssFontFamily,
          embeddedWebViewFontLoaded: Boolean(embeddedCssFamily),
          embeddedCssFamily,
          fontKerning: 'none',
          fontVariantLigatures: 'none',
          previewScaleX,
          fontSizePx,
          lineHeightPx,
          lsbPx: inkMetrics.lsbPx,
          rsbPx: inkMetrics.rsbPx,
          leadingSpacePx: inkMetrics.leadingSpacePx,
          finalLeftPx: horiz.finalLeftPx,
          finalTopPx,
          finalWidthPx: horiz.finalWidthPx,
          origWidthPx,
          layoutLeftPx: horiz.layoutLeftPx,
          layoutWidthPx: horiz.layoutWidthPx,
          cssLetterSpacingPx,
          align,
        };
      }
    }

    const joinedPreviewText =
      isParagraphTarget && sortedLines.length >= 2
        ? buildSmartJoinedTextFromFlatLines(sortedLines, pageNumber, pageWidthPt, pageHeightPt)
        : primaryLine?.text ?? null;

    const displayFontFamily = primaryLine
      ? formatFlatFontFamilyDisplayName(primaryLine.fontName || primaryLine.rawFontName)
      : null;

    const specsObject: Record<string, unknown> = {
      pdfObject: {
        id: isParagraphTarget ? persistedParagraph?.id ?? hitItem.id : hitItem.id,
        kind: isParagraphTarget ? 'paragraph' : hitItem.kind,
        pageNumber,
        pageSizePt: {
          width: Number(pageWidthPt.toFixed(2)),
          height: Number(pageHeightPt.toFixed(2)),
        },
        scale: Number(scale.toFixed(4)),
        objectPathsCount: totalObjectPathsCount,
        inFormXObject: hitItem.inFormXObject,
        isSharedForm: hitItem.isSharedForm,
        boundsNorm: {
          x: Number(effectiveBoundsNorm.x.toFixed(5)),
          y: Number(effectiveBoundsNorm.y.toFixed(5)),
          width: Number(effectiveBoundsNorm.width.toFixed(5)),
          height: Number(effectiveBoundsNorm.height.toFixed(5)),
        },
        boundsPt: {
          x: Number((effectiveBoundsNorm.x * pageWidthPt).toFixed(2)),
          y: Number((effectiveBoundsNorm.y * pageHeightPt).toFixed(2)),
          width: Number((effectiveBoundsNorm.width * pageWidthPt).toFixed(2)),
          height: Number((effectiveBoundsNorm.height * pageHeightPt).toFixed(2)),
        },
        ...(primaryLine
          ? {
              lineCount: sortedLines.length,
              text: joinedPreviewText,
              rawFontName: primaryLine.rawFontName,
              displayFontFamily,
              isEmbedded: primaryLine.isEmbedded,
              fontSizePt: Number(primaryLine.fontSizePt.toFixed(2)),
              isBold: primaryLine.isBold,
              isItalic: primaryLine.isItalic,
              letterSpacingPt:
                typeof primaryLine.letterSpacingPt === 'number'
                  ? Number(primaryLine.letterSpacingPt.toFixed(3))
                  : null,
              detectedAlign: primaryLine.detectedAlign,
              rotationDeg: Number(primaryLine.rotationDeg.toFixed(2)),
              fillColor: primaryLine.fillColorHex,
              baselineYNorm:
                typeof primaryLine.baselineYNorm === 'number'
                  ? Number(primaryLine.baselineYNorm.toFixed(5))
                  : null,
            }
          : {}),
        ...(hitItem.kind === 'image'
          ? {
              pixelWidth: hitItem.image.pixelWidth,
              pixelHeight: hitItem.image.pixelHeight,
              matrix: hitItem.image.matrix.map((n) => Number(n.toFixed(4))),
            }
          : {}),
        ...(hitItem.kind === 'shape'
          ? {
              fillColor: hitItem.path.fillColorHex,
              strokeColor: hitItem.path.strokeColorHex,
              strokeWidthPt: Number(hitItem.path.strokeWidthPt.toFixed(2)),
              fillOpacity: hitItem.path.fillOpacity ?? null,
              strokeOpacity: hitItem.path.strokeOpacity ?? null,
              lineStyle: hitItem.path.lineStyle ?? 'solid',
              isWhiteOrHidden: Boolean(hitItem.path.isWhiteOrHidden),
            }
          : {}),
      },
      ...(webViewLayout
        ? {
            webViewInlineEditLayout: {
              mode: webViewLayout.mode,
              cssFontFamily: webViewLayout.cssFontFamily,
              embeddedWebViewFontLoaded: webViewLayout.embeddedWebViewFontLoaded,
              embeddedCssFamily: webViewLayout.embeddedCssFamily,
              fontKerning: webViewLayout.fontKerning,
              fontVariantLigatures: webViewLayout.fontVariantLigatures,
              align: webViewLayout.align,
              previewScaleX: Number(webViewLayout.previewScaleX.toFixed(4)),
              fontSizePx: Number(webViewLayout.fontSizePx.toFixed(2)),
              lineHeightPx: Number(webViewLayout.lineHeightPx.toFixed(2)),
              cssLetterSpacingPx: Number(webViewLayout.cssLetterSpacingPx.toFixed(3)),
              leadingSpacePx: Number(webViewLayout.leadingSpacePx.toFixed(2)),
              lsbPx: Number(webViewLayout.lsbPx.toFixed(2)),
              rsbPx: Number(webViewLayout.rsbPx.toFixed(2)),
              origWidthPx: Number(webViewLayout.origWidthPx.toFixed(2)),
              finalLeftPx: Number(webViewLayout.finalLeftPx.toFixed(2)),
              finalTopPx: Number(webViewLayout.finalTopPx.toFixed(2)),
              finalWidthPx: Number(webViewLayout.finalWidthPx.toFixed(2)),
              layoutLeftPx: Number(webViewLayout.layoutLeftPx.toFixed(2)),
              layoutWidthPx: Number(webViewLayout.layoutWidthPx.toFixed(2)),
            },
          }
        : {}),
      ...(persistedParagraph
        ? {
            persistedParagraph: {
              id: persistedParagraph.id,
              align: persistedParagraph.align,
              maxWidthPt: Number(persistedParagraph.maxWidthPt.toFixed(2)),
              lineHeightPt: Number(persistedParagraph.lineHeightPt.toFixed(2)),
              customHeightPt:
                typeof persistedParagraph.customHeightPt === 'number'
                  ? Number(persistedParagraph.customHeightPt.toFixed(2))
                  : null,
              expectedLineCount: persistedParagraph.expectedLineCount ?? null,
              unionBoundsNorm: {
                x: Number(persistedParagraph.unionBoundsNorm.x.toFixed(5)),
                y: Number(persistedParagraph.unionBoundsNorm.y.toFixed(5)),
                width: Number(persistedParagraph.unionBoundsNorm.width.toFixed(5)),
                height: Number(persistedParagraph.unionBoundsNorm.height.toFixed(5)),
              },
            },
          }
        : {}),
    };

    return {
      isParagraphTarget,
      sortedLines,
      primaryLine,
      displayFontFamily,
      joinedPreviewText,
      totalObjectPathsCount,
      boundsFormatted,
      webViewLayout,
      specsJson: JSON.stringify(specsObject, null, 2),
    };
  }, [payload, embeddedFontVersion]);

  const handleCopySpecs = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(computed.specsJson);
      } else {
        const ta = document.createElement('textarea');
        ta.value = computed.specsJson;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures silently
    }
  };

  const { hitItem, pageNumber, persistedParagraph, scale } = payload;
  const headerTitle = computed.isParagraphTarget
    ? `Paragraph Properties (${computed.sortedLines.length} lines)`
    : hitItem.kind === 'text'
    ? 'Flat Text Properties'
    : hitItem.kind === 'image'
    ? 'Flat Image Properties'
    : 'Flat Path Properties';

  const HeaderIcon =
    hitItem.kind === 'text' ? Type : hitItem.kind === 'image' ? ImageIcon : Shapes;

  const SpecRow: React.FC<{ label: string; value: React.ReactNode; mono?: boolean }> = ({
    label,
    value,
    mono = true,
  }) => (
    <div className="grid grid-cols-[136px_1fr] gap-2 py-1 border-b border-slate-100 dark:border-neutral-800/80 last:border-b-0 items-baseline">
      <span className="text-[11px] font-medium text-slate-500 dark:text-neutral-400 select-none">
        {label}
      </span>
      <span
        className={`text-[11px] text-slate-900 dark:text-neutral-100 break-all ${
          mono ? 'font-mono' : ''
        }`}
      >
        {value}
      </span>
    </div>
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="flat-edit-properties-modal-title"
      onPointerDownCapture={bringToFront}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      style={{ zIndex }}
      className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
    >
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className="w-full max-w-xl max-h-[85vh] flex flex-col bg-white dark:bg-neutral-900 border border-slate-200 dark:border-neutral-700 rounded-xl shadow-2xl overflow-hidden text-left"
      >
        <div className="px-4 py-3 bg-slate-50/90 dark:bg-neutral-800/80 border-b border-slate-200 dark:border-neutral-700 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <HeaderIcon className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <h2
              id="flat-edit-properties-modal-title"
              className="text-sm font-semibold text-slate-900 dark:text-neutral-100 truncate"
            >
              {headerTitle}
            </h2>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              aria-label="Close properties dialog"
              onClick={onClose}
              className="p-1 rounded text-slate-500 hover:text-slate-800 dark:text-neutral-400 dark:hover:text-neutral-100 hover:bg-slate-200/70 dark:hover:bg-neutral-700/70 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-4 overflow-y-auto space-y-4">
          {/* Section 1: PDF Object */}
          <section className="rounded-lg border border-slate-200 dark:border-neutral-700/80 bg-slate-50/40 dark:bg-neutral-800/30 overflow-hidden">
            <div className="px-3 py-1.5 bg-slate-100/80 dark:bg-neutral-800/80 border-b border-slate-200 dark:border-neutral-700/80 flex items-center gap-1.5">
              <Info className="w-3.5 h-3.5 text-slate-500 dark:text-neutral-400" />
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-neutral-300">
                PDF Object
              </h3>
            </div>
            <div className="px-3 py-1.5">
              <SpecRow
                label="ID"
                value={computed.isParagraphTarget ? persistedParagraph?.id ?? hitItem.id : hitItem.id}
              />
              <SpecRow
                label="Kind"
                value={
                  computed.isParagraphTarget
                    ? `paragraph (${computed.sortedLines.length} text lines)`
                    : hitItem.kind
                }
              />
              <SpecRow label="Page" value={`${pageNumber} (zoom ${Math.round(scale * 100)}%)`} />
              {computed.joinedPreviewText !== null && (
                <SpecRow
                  label="Text"
                  mono={false}
                  value={
                    <span className="whitespace-pre-wrap break-words font-sans text-slate-800 dark:text-neutral-200">
                      {computed.joinedPreviewText.length > 260
                        ? `${computed.joinedPreviewText.slice(0, 260)}…`
                        : computed.joinedPreviewText}
                    </span>
                  }
                />
              )}
              {computed.primaryLine && (
                <>
                  <SpecRow label="Raw Font Name" value={computed.primaryLine.rawFontName || '—'} />
                  <SpecRow
                    label="Display Font"
                    value={`${computed.displayFontFamily || '—'}${
                      computed.primaryLine.isEmbedded ? ' (embedded)' : ' (external)'
                    }`}
                  />
                  <SpecRow
                    label="Font Size / Style"
                    value={`${fmtNum(computed.primaryLine.fontSizePt, 2)} pt · Bold: ${
                      computed.primaryLine.isBold ? 'Yes' : 'No'
                    } · Italic: ${computed.primaryLine.isItalic ? 'Yes' : 'No'}`}
                  />
                  <SpecRow
                    label="Letter Spacing"
                    value={
                      typeof computed.primaryLine.letterSpacingPt === 'number'
                        ? `${fmtNum(computed.primaryLine.letterSpacingPt, 3)} pt`
                        : '0 pt (default)'
                    }
                  />
                  <SpecRow
                    label="Align / Rotation"
                    value={`${computed.primaryLine.detectedAlign} · ${fmtNum(
                      computed.primaryLine.rotationDeg,
                      2
                    )}°`}
                  />
                  <SpecRow
                    label="Fill Color"
                    value={
                      computed.primaryLine.fillColorHex ? (
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className="inline-block w-3 h-3 rounded-sm border border-slate-300 dark:border-neutral-600 shrink-0"
                            style={{ backgroundColor: computed.primaryLine.fillColorHex }}
                          />
                          <span>{computed.primaryLine.fillColorHex}</span>
                        </span>
                      ) : (
                        '—'
                      )
                    }
                  />
                  <SpecRow
                    label="Baseline Y (norm)"
                    value={fmtNum(computed.primaryLine.baselineYNorm, 5)}
                  />
                </>
              )}
              {hitItem.kind === 'image' && (
                <>
                  <SpecRow
                    label="Pixel Dimensions"
                    value={`${hitItem.image.pixelWidth} × ${hitItem.image.pixelHeight} px`}
                  />
                  <SpecRow
                    label="Transform Matrix"
                    value={`[${hitItem.image.matrix.map((n) => fmtNum(n, 3)).join(', ')}]`}
                  />
                </>
              )}
              {hitItem.kind === 'shape' && (
                <>
                  <SpecRow
                    label="Fill / Stroke"
                    value={
                      <span className="inline-flex flex-wrap items-center gap-2">
                        <span>Fill: {hitItem.path.fillColorHex ?? 'none'}</span>
                        <span>·</span>
                        <span>Stroke: {hitItem.path.strokeColorHex ?? 'none'}</span>
                      </span>
                    }
                  />
                  <SpecRow
                    label="Stroke Width / Style"
                    value={`${fmtNum(hitItem.path.strokeWidthPt, 2)} pt · ${
                      hitItem.path.lineStyle ?? 'solid'
                    }`}
                  />
                  <SpecRow
                    label="Opacity"
                    value={`Fill: ${fmtNum(hitItem.path.fillOpacity ?? 1, 2)} · Stroke: ${fmtNum(
                      hitItem.path.strokeOpacity ?? 1,
                      2
                    )}`}
                  />
                </>
              )}
              <SpecRow
                label="Object Paths"
                value={`${computed.totalObjectPathsCount}${
                  hitItem.isSharedForm
                    ? ' (shared Form XObject)'
                    : hitItem.inFormXObject
                    ? ' (in Form XObject)'
                    : ''
                }`}
              />
              <SpecRow label="Bounds (norm)" value={computed.boundsFormatted.normStr} />
              <SpecRow label="Bounds (pt)" value={computed.boundsFormatted.ptStr} />
            </div>
          </section>

          {/* Section 2: WebView2 Inline Edit Layout (for text / paragraph) */}
          {computed.webViewLayout && (
            <section className="rounded-lg border border-slate-200 dark:border-neutral-700/80 bg-slate-50/40 dark:bg-neutral-800/30 overflow-hidden">
              <div className="px-3 py-1.5 bg-slate-100/80 dark:bg-neutral-800/80 border-b border-slate-200 dark:border-neutral-700/80 flex items-center justify-between gap-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-neutral-300">
                  WebView2 Inline Edit Layout
                </h3>
                <span className="text-[10px] font-mono text-slate-500 dark:text-neutral-400">
                  {computed.webViewLayout.mode} · scale={fmtNum(scale, 3)}
                </span>
              </div>
              <div className="px-3 py-1.5">
                <SpecRow
                  label="Embedded Font"
                  mono={false}
                  value={
                    computed.webViewLayout.embeddedWebViewFontLoaded ? (
                      <span className="inline-flex items-center gap-1.5">
                        <span className="inline-block w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                        <span className="font-medium text-emerald-700 dark:text-emerald-400">
                          Loaded
                        </span>
                        <span className="font-mono text-slate-500 dark:text-neutral-400">
                          ({computed.webViewLayout.embeddedCssFamily})
                        </span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-slate-500 dark:text-neutral-400">
                        <span className="inline-block w-2 h-2 rounded-full bg-slate-400 dark:bg-neutral-500 shrink-0" />
                        <span>
                          {computed.primaryLine?.isEmbedded
                            ? 'Fallback stack (not loaded)'
                            : 'Fallback stack (external font)'}
                        </span>
                      </span>
                    )
                  }
                />
                <SpecRow label="cssFontFamily" value={computed.webViewLayout.cssFontFamily} />
                <SpecRow
                  label="Kerning / Ligatures"
                  value="fontKerning: none · fontVariantLigatures: none"
                />
                <SpecRow
                  label="previewScaleX"
                  value={fmtNum(computed.webViewLayout.previewScaleX, 4)}
                />
                <SpecRow
                  label="fontSizePx / lineH"
                  value={`${fmtNum(computed.webViewLayout.fontSizePx, 2)} px · ${fmtNum(
                    computed.webViewLayout.lineHeightPx,
                    2
                  )} px`}
                />
                <SpecRow
                  label="lsbPx / rsbPx"
                  value={`lsb=${fmtNum(computed.webViewLayout.lsbPx, 2)} px · rsb=${fmtNum(
                    computed.webViewLayout.rsbPx,
                    2
                  )} px · leadSp=${fmtNum(computed.webViewLayout.leadingSpacePx, 2)} px`}
                />
                <SpecRow
                  label="finalLeft / finalTop"
                  value={`left=${fmtNum(computed.webViewLayout.finalLeftPx, 2)} px · top=${fmtNum(
                    computed.webViewLayout.finalTopPx,
                    2
                  )} px`}
                />
                <SpecRow
                  label="finalW / origW"
                  value={`final=${fmtNum(
                    computed.webViewLayout.finalWidthPx,
                    2
                  )} px · orig=${fmtNum(computed.webViewLayout.origWidthPx, 2)} px`}
                />
                <SpecRow
                  label="layoutLeft / layoutW"
                  value={`left=${fmtNum(
                    computed.webViewLayout.layoutLeftPx,
                    2
                  )} px · w=${fmtNum(computed.webViewLayout.layoutWidthPx, 2)} px`}
                />
              </div>
            </section>
          )}

          {/* Section 3: Persisted Paragraph Metadata */}
          {persistedParagraph && (
            <section className="rounded-lg border border-slate-200 dark:border-neutral-700/80 bg-slate-50/40 dark:bg-neutral-800/30 overflow-hidden">
              <div className="px-3 py-1.5 bg-slate-100/80 dark:bg-neutral-800/80 border-b border-slate-200 dark:border-neutral-700/80">
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-neutral-300">
                  Persisted Paragraph Metadata
                </h3>
              </div>
              <div className="px-3 py-1.5">
                <SpecRow label="Paragraph ID" value={persistedParagraph.id} />
                <SpecRow
                  label="Align / Lines"
                  value={`${persistedParagraph.align} · expectedLineCount=${
                    persistedParagraph.expectedLineCount ?? '—'
                  }`}
                />
                <SpecRow
                  label="maxWidthPt / lineH"
                  value={`${fmtNum(persistedParagraph.maxWidthPt, 2)} pt · lineHeight=${fmtNum(
                    persistedParagraph.lineHeightPt,
                    2
                  )} pt`}
                />
                <SpecRow
                  label="customHeightPt"
                  value={
                    typeof persistedParagraph.customHeightPt === 'number'
                      ? `${fmtNum(persistedParagraph.customHeightPt, 2)} pt`
                      : '—'
                  }
                />
                <SpecRow
                  label="unionBoundsNorm"
                  value={`x=${fmtNum(persistedParagraph.unionBoundsNorm.x, 4)}, y=${fmtNum(
                    persistedParagraph.unionBoundsNorm.y,
                    4
                  )}, w=${fmtNum(persistedParagraph.unionBoundsNorm.width, 4)}, h=${fmtNum(
                    persistedParagraph.unionBoundsNorm.height,
                    4
                  )}`}
                />
              </div>
            </section>
          )}
        </div>

        <div className="px-4 py-2.5 bg-slate-50/80 dark:bg-neutral-800/60 border-t border-slate-200 dark:border-neutral-700 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleCopySpecs()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border border-slate-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 text-slate-700 dark:text-neutral-200 hover:bg-slate-100 dark:hover:bg-neutral-700 transition-colors cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Copied!</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Copy Specs</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-md text-xs font-medium bg-slate-900 dark:bg-neutral-100 text-white dark:text-neutral-900 hover:bg-slate-800 dark:hover:bg-neutral-200 transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
