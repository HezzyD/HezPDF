import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { Lock, Unlock } from 'lucide-react';
import {
  AnnotationStyle,
  DebugHighlightSelection,
  DistanceScale,
  LineCapAlign,
  LineCapStyle,
  MeasureSettings,
  OcrResultBlock,
  PageSnapTargets,
  PageTriageInfo,
  PdfAnnotation,
  PendingCursorPaste,
  PredefinedStamp,
  RichTextRun,
  RichTextSelectionRange,
  SearchMatch,
  SnapGuideLine,
  SnapOffsetSettings,
  SnapProximitySettings,
  ToolId,
  ToolSnapSettingsMap,
  VectorLineSnapTarget,
} from '../types/pdf';
import { getOcrGeometryEngine } from '../utils/ocrEngine';
import {
  buildCleanClipboardHtml,
  buildNormalizedOcrTextLayout,
  extractNormalizedTextLayerSelection,
  type SelectableTextSpan,
} from '../utils/ocrTextLayout';
import {
  computeClippedLineEndpoints,
  computeMeasureTextAngleDeg,
  getCapMetrics,
  getEffectiveAnnotEndCap,
  getEffectiveAnnotStartCap,
  resolveCapAlign,
} from '../utils/lineCaps';
import { computeScaledDistanceLabel } from '../utils/pdfOperations';
import {
  DEFAULT_TYPEWRITER_BASELINE_PAD_PCT,
  augmentSnapTargetsWithAnnotations,
  deduplicateVectorLineSnapTargets,
  extractPageSnapTargets,
  getBorderBoxCenterInsetPt,
  getToolBorderOffsetPt,
  getTypewriterBaselineOffsetPt,
  resolveEffectiveSnapConfig,
  solveBoxMoveSnap,
  solveLineEndpointSnap,
  solvePointSnap,
  solveSmartStampSnap,
  solveSmartTypewriterSnap,
  solveStampMoveSnap,
  solveTextAnnotationMoveSnap,
} from '../utils/snapEngine';
import { getStrokeDashArray } from '../utils/styleCapabilities';
import {
  getAnnotationRuns,
  getEditableSelectionOffsets,
  readPlainTextFromEditable,
  sanitizeTextForWinAnsiDetailed,
  formatSanitizationToast,
  setEditableSelectionOffsets,
  spliceTextIntoRuns,
  splitRunsIntoLines,
  updateRunsFromPlainTextDiff,
  wasRecentRibbonInteraction,
} from '../utils/richText';
import { computeFormFieldFontSizePt, resolveCanvasFontFamily } from '../utils/formFieldFit';
import { getStampSymbolById, stampColorToRgba } from '../utils/stampSymbols';
import {
  TEXTBOX_INDENT_STEP_PT,
  TEXTBOX_MIN_SIZE_PT,
  computeTextboxAutoGrowPatch,
  computeTextboxBoxMetrics,
  resolveRotatedBoxGeometry,
  resolveTextboxEffectiveFontSizePt,
  resolveTextboxLineHeight,
  resolveTextboxNoWrap,
} from '../utils/textboxLayout';
import {
  computeTypewriterFitBoxPatch,
  computeTypewriterFitScale,
  computeTypewriterInitialHeightPt,
  computeTypewriterResizePatch,
  computeTypewriterTypingPatch,
  normalizeTypewriterRotationDeg,
  resolveTypewriterLocalSizePt,
} from '../utils/typewriterLayout';
import { isCanvasCompletelyBlankWhite } from '../utils/pdfJsConfig';
import { BASE_TIER_Z } from '../utils/uiStacking';
import {
  HOVER_GLOW_INNER_COLOR,
  HOVER_GLOW_OUTER_COLOR,
  getAnnotationHoverGlowMetrics,
  getSvgHoverGlowStrokeProps,
  isSvgHoverGlowAnnotation,
} from '../utils/hoverGlow';
import { StampSymbolSvg } from './StampSymbolSvg';

export interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  initialBaseSize?: { width: number; height: number };
  scale: number;
  activeTool: ToolId;
  activeStyle: AnnotationStyle;
  distanceScale: DistanceScale;
  measureSettings: MeasureSettings;
  activeStamp: PredefinedStamp | null;
  pendingTypewriterText: string | null;
  onConsumePendingTypewriterText: () => void;
  focusTextareaRequest: { annotId: string; nonce: number } | null;
  restoreRichTextFocusNonce?: number | null;
  onManualTextEdit: (annotId: string) => void;
  onCommitStampSize: (stampId: string, widthPt: number, heightPt: number) => void;
  pendingCursorPaste: PendingCursorPaste | null;
  onPlaceCursorPaste: (pageNumber: number, normX: number, normY: number) => void;
  annotations: PdfAnnotation[];
  selectedAnnotationIds: string[];
  searchMatches: SearchMatch[];
  activeSearchMatchId: string | null;
  ocrBlocks: OcrResultBlock[];
  showOcrOverlay: boolean;
  docKey?: string;
  showPostOcrHeadsUp?: boolean;
  detectedRasterLines?: VectorLineSnapTarget[];
  skipAutoLineDetect?: boolean;
  showRasterLineDebugOverlay?: boolean;
  onPageTriage?: (triage: PageTriageInfo) => void;
  onDetectedRasterLines?: (pageNumber: number, lines: VectorLineSnapTarget[]) => void;
  globalSnapEnabled: boolean;
  toolSnapSettings: ToolSnapSettingsMap;
  snapProximity: SnapProximitySettings;
  snapOffsetSettings: SnapOffsetSettings;
  ctrlPressed: boolean;
  shiftPressed: boolean;
  inspectorPickActive: boolean;
  activeDebugHighlight: DebugHighlightSelection | null;
  onDebugCanvasPick: (pageNumber: number, xPt: number, yPt: number) => void;
  onSelectAnnotations: (ids: string[]) => void;
  onAddAnnotation: (annot: PdfAnnotation) => void;
  onUpdateAnnotation: (
    id: string,
    patch: Partial<PdfAnnotation>,
    options?: { skipHistory?: boolean }
  ) => void;
  onBatchUpdateAnnotations: (
    updates: Array<{ id: string; patch: Partial<PdfAnnotation> }>,
    options?: { skipHistory?: boolean }
  ) => void;
  onDeleteAnnotation: (id: string) => void;
  onPageDimensions: (pageNumber: number, width: number, height: number, rotation: number) => void;
  onAnnotationContextMenu: (e: React.MouseEvent, annot: PdfAnnotation) => void;
  onSnapshotCaptured: (result: { dataUrl: string; pdfWidth: number; pdfHeight: number }) => void;
  onTextCopied?: (text: string) => void;
  onRichTextSelectionChange: (sel: RichTextSelectionRange | null) => void;
  onRichTextShortcut: (
    annotId: string,
    kind: 'bold' | 'italic' | 'underline',
    sel: { start: number; end: number }
  ) => void;
  onSanitizationNotice: (msg: string) => void;
  onRenderError?: (pageNumber: number, message: string) => void;
  onBeginAnnotationEdit?: () => void;
}

interface TextSpanItem {
  key: string;
  str: string;
  leftPct: number;
  topPct: number;
  fontSizePt: number;
  scaleX: number;
  angleDeg: number;
  widthPct?: number;
  hasEOL?: boolean;
  lineIdx?: number;
  isSeparator?: boolean;
  isLineBreak?: boolean;
}

type HandleDir = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'p1' | 'p2' | 'ptr';

const EMPTY_TARGETS: PageSnapTargets = {
  textLines: [],
  textChunks: [],
  vectorLines: [],
};

const BOX_CREATION_TOOLS = new Set<ToolId>([
  'area-highlight',
  'rect',
  'oval',
  'cloud',
  'textbox',
  'callout',
  'form-textfield',
  'snapshot',
]);

const LINE_CREATION_TOOLS = new Set<ToolId>(['line', 'arrow', 'distance']);

function buildCloudPath(x: number, y: number, w: number, h: number): string {
  const safeW = Math.max(12, w);
  const safeH = Math.max(12, h);
  const arcSize = Math.max(10, Math.min(24, Math.min(safeW, safeH) / 3));
  const cols = Math.max(2, Math.round(safeW / arcSize));
  const rows = Math.max(2, Math.round(safeH / arcSize));
  const stepX = safeW / cols;
  const stepY = safeH / rows;
  const parts: string[] = [`M ${x} ${y}`];

  for (let i = 0; i < cols; i++) {
    const sx = x + i * stepX;
    const ex = sx + stepX;
    const mx = (sx + ex) / 2;
    parts.push(`Q ${mx} ${y - stepX * 0.42} ${ex} ${y}`);
  }
  for (let i = 0; i < rows; i++) {
    const sy = y + i * stepY;
    const ey = sy + stepY;
    const my = (sy + ey) / 2;
    parts.push(`Q ${x + safeW + stepY * 0.42} ${my} ${x + safeW} ${ey}`);
  }
  for (let i = cols - 1; i >= 0; i--) {
    const sx = x + (i + 1) * stepX;
    const ex = x + i * stepX;
    const mx = (sx + ex) / 2;
    parts.push(`Q ${mx} ${y + safeH + stepX * 0.42} ${ex} ${y + safeH}`);
  }
  for (let i = rows - 1; i >= 0; i--) {
    const sy = y + (i + 1) * stepY;
    const ey = y + i * stepY;
    const my = (sy + ey) / 2;
    parts.push(`Q ${x - stepY * 0.42} ${my} ${x} ${ey}`);
  }
  parts.push('Z');
  return parts.join(' ');
}

function renderSvgLineCap(
  keyPrefix: string,
  px: number,
  py: number,
  outwardAngleRad: number,
  cap: LineCapStyle,
  align: LineCapAlign | undefined,
  color: string,
  strokeWidthPt: number,
  scale: number,
  opacity: number,
  glow?: { color: string; expandPx: number }
): React.ReactNode {
  if (!cap || cap === 'none') return null;
  const resolvedAlign = resolveCapAlign(cap, align);
  const m = getCapMetrics(strokeWidthPt, scale);
  const size = m.arrowLen;
  const cos = Math.cos(outwardAngleRad);
  const sin = Math.sin(outwardAngleRad);
  const toScreen = (lx: number, ly: number) => ({
    x: px + lx * cos - ly * sin,
    y: py + lx * sin + ly * cos,
  });

  const effOpacity = glow ? 1 : opacity;
  const fillProps = glow
    ? {
        fill: 'none',
        stroke: glow.color,
        strokeWidth: glow.expandPx,
        strokeLinejoin: 'round' as const,
      }
    : { fill: color };
  const strokeProps = (baseSw: number) => ({
    fill: 'none',
    stroke: glow ? glow.color : color,
    strokeWidth: glow ? baseSw + glow.expandPx : baseSw,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  });

  switch (cap) {
    case 'closed-arrow': {
      const shiftX = resolvedAlign === 'center' ? size / 2 : 0;
      const tip = toScreen(shiftX, 0);
      const p1 = toScreen(-size + shiftX, -m.arrowHalfW);
      const p2 = toScreen(-size + shiftX, m.arrowHalfW);
      return (
        <polygon
          key={keyPrefix}
          points={`${tip.x},${tip.y} ${p1.x},${p1.y} ${p2.x},${p2.y}`}
          {...fillProps}
          opacity={effOpacity}
        />
      );
    }
    case 'open-arrow': {
      const shiftX = resolvedAlign === 'center' ? size / 2 : 0;
      const tip = toScreen(shiftX, 0);
      const p1 = toScreen(-size + shiftX, -m.arrowHalfW);
      const p2 = toScreen(-size + shiftX, m.arrowHalfW);
      return (
        <polyline
          key={keyPrefix}
          points={`${p1.x},${p1.y} ${tip.x},${tip.y} ${p2.x},${p2.y}`}
          {...strokeProps(m.capSw)}
          opacity={effOpacity}
        />
      );
    }
    case 'stealth-arrow': {
      const shiftX = resolvedAlign === 'center' ? size * 0.575 : 0;
      const tip = toScreen(shiftX, 0);
      const p1 = toScreen(-size * 1.15 + shiftX, -size * 0.5);
      const p2 = toScreen(-size * 0.72 + shiftX, 0);
      const p3 = toScreen(-size * 1.15 + shiftX, size * 0.5);
      return (
        <polygon
          key={keyPrefix}
          points={`${tip.x},${tip.y} ${p1.x},${p1.y} ${p2.x},${p2.y} ${p3.x},${p3.y}`}
          {...fillProps}
          opacity={effOpacity}
        />
      );
    }
    case 'reverse-closed-arrow': {
      const shiftX = resolvedAlign === 'center' ? size / 2 : 0;
      const tip = toScreen(-size + shiftX, 0);
      const p1 = toScreen(shiftX, -m.arrowHalfW);
      const p2 = toScreen(shiftX, m.arrowHalfW);
      return (
        <polygon
          key={keyPrefix}
          points={`${tip.x},${tip.y} ${p1.x},${p1.y} ${p2.x},${p2.y}`}
          {...fillProps}
          opacity={effOpacity}
        />
      );
    }
    case 'reverse-open-arrow': {
      const shiftX = resolvedAlign === 'center' ? size / 2 : 0;
      const tip = toScreen(-size + shiftX, 0);
      const p1 = toScreen(shiftX, -m.arrowHalfW);
      const p2 = toScreen(shiftX, m.arrowHalfW);
      return (
        <polyline
          key={keyPrefix}
          points={`${p1.x},${p1.y} ${tip.x},${tip.y} ${p2.x},${p2.y}`}
          {...strokeProps(m.capSw)}
          opacity={effOpacity}
        />
      );
    }
    case 'reverse-stealth-arrow': {
      const shiftX = resolvedAlign === 'center' ? size * 0.575 : 0;
      const tip = toScreen(-size * 1.15 + shiftX, 0);
      const p1 = toScreen(shiftX, -size * 0.5);
      const p2 = toScreen(-size * 0.43 + shiftX, 0);
      const p3 = toScreen(shiftX, size * 0.5);
      return (
        <polygon
          key={keyPrefix}
          points={`${tip.x},${tip.y} ${p1.x},${p1.y} ${p2.x},${p2.y} ${p3.x},${p3.y}`}
          {...fillProps}
          opacity={effOpacity}
        />
      );
    }
    case 'dot': {
      const cxOff = resolvedAlign === 'edge' ? -m.dotR : 0;
      const c = toScreen(cxOff, 0);
      return <circle key={keyPrefix} cx={c.x} cy={c.y} r={m.dotR} {...fillProps} opacity={effOpacity} />;
    }
    case 'open-dot': {
      const cxOff = resolvedAlign === 'edge' ? -(m.openDotR + m.openDotSw / 2) : 0;
      const c = toScreen(cxOff, 0);
      return (
        <circle
          key={keyPrefix}
          cx={c.x}
          cy={c.y}
          r={m.openDotR}
          fill={glow ? 'none' : '#FFFFFF'}
          stroke={glow ? glow.color : color}
          strokeWidth={glow ? m.openDotSw + glow.expandPx : m.openDotSw}
          opacity={effOpacity}
        />
      );
    }
    case 'square': {
      const s = m.squareSide / 2;
      const shiftX = resolvedAlign === 'edge' ? -s : 0;
      const p1 = toScreen(-s + shiftX, -s);
      const p2 = toScreen(s + shiftX, -s);
      const p3 = toScreen(s + shiftX, s);
      const p4 = toScreen(-s + shiftX, s);
      return (
        <polygon
          key={keyPrefix}
          points={`${p1.x},${p1.y} ${p2.x},${p2.y} ${p3.x},${p3.y} ${p4.x},${p4.y}`}
          {...fillProps}
          opacity={effOpacity}
        />
      );
    }
    case 'diamond': {
      const d = m.diamondHalfLen;
      const w = m.diamondHalfW;
      const shiftX = resolvedAlign === 'edge' ? -d : 0;
      const p1 = toScreen(d + shiftX, 0);
      const p2 = toScreen(shiftX, w);
      const p3 = toScreen(-d + shiftX, 0);
      const p4 = toScreen(shiftX, -w);
      return (
        <polygon
          key={keyPrefix}
          points={`${p1.x},${p1.y} ${p2.x},${p2.y} ${p3.x},${p3.y} ${p4.x},${p4.y}`}
          {...fillProps}
          opacity={effOpacity}
        />
      );
    }
    case 'tick': {
      const t = m.tickHalfLen;
      const shiftX = resolvedAlign === 'edge' ? -m.capSw / 2 : 0;
      const p1 = toScreen(shiftX, -t);
      const p2 = toScreen(shiftX, t);
      return (
        <line
          key={keyPrefix}
          x1={p1.x}
          y1={p1.y}
          x2={p2.x}
          y2={p2.y}
          {...strokeProps(m.capSw)}
          opacity={effOpacity}
        />
      );
    }
    case 'arch-slash': {
      const d = m.archHalfSpan;
      const shiftX = resolvedAlign === 'edge' ? -(m.capSw * Math.sqrt(2)) / 2 : 0;
      const p1 = toScreen(-d + shiftX, -d);
      const p2 = toScreen(d + shiftX, d);
      return (
        <line
          key={keyPrefix}
          x1={p1.x}
          y1={p1.y}
          x2={p2.x}
          y2={p2.y}
          {...strokeProps(m.capSw)}
          opacity={effOpacity}
        />
      );
    }
    case 'half-stroke': {
      const d = m.archHalfSpan;
      const shiftX = resolvedAlign === 'edge' ? -m.capSw / 2 : 0;
      const flipSide = cos > 1e-6 || (Math.abs(cos) <= 1e-6 && sin > 0);
      const tailY = flipSide ? d : -d;
      const tip = toScreen(shiftX, 0);
      const tail = toScreen(-d + shiftX, tailY);
      return (
        <line
          key={keyPrefix}
          x1={tail.x}
          y1={tail.y}
          x2={tip.x}
          y2={tip.y}
          {...strokeProps(m.capSw)}
          opacity={effOpacity}
        />
      );
    }
    default:
      return null;
  }
}

interface RichTextInlineEditorProps {
  annot: PdfAnnotation;
  scale: number;
  fitScale?: number;
  pageWidthPt?: number;
  pageHeightPt?: number;
  forceWrap?: boolean;
  isEditing: boolean;
  focusNonce: number | null;
  restoreFocusNonce?: number | null;
  onCommit: (nextText: string, nextRuns?: RichTextRun[]) => void;
  onExit: () => void;
  onManualEdit: () => void;
  onSelectionChange: (sel: RichTextSelectionRange | null) => void;
  onShortcut: (kind: 'bold' | 'italic' | 'underline', sel: { start: number; end: number }) => void;
  onSanitizationNotice: (msg: string) => void;
}

const RichTextInlineDisplay: React.FC<{
  annot: PdfAnnotation;
  scale: number;
  fitScale?: number;
}> = ({ annot, scale, fitScale = 1 }) => {
  const runs = getAnnotationRuns(annot);
  const runLines = splitRunsIntoLines(runs);
  const noWrapLine = resolveTextboxNoWrap(annot);
  const baseAlign = annot.style.textAlign || annot.textAlign || 'left';
  const vAlign = annot.style.verticalAlign || 'top';
  const isUnifiedBox = annot.type === 'textbox' || annot.type === 'callout';
  const lh = isUnifiedBox
    ? resolveTextboxLineHeight(annot.style)
    : annot.style.lineHeight ?? 1;
  const effScale = annot.type === 'typewriter' ? fitScale : 1;
  const isBaseSup = annot.style.textScript === 'superscript';
  const isBaseSub = annot.style.textScript === 'subscript';
  const baseFontPx = (annot.style.fontSize || 12) * effScale * scale;
  const effFontPx = isUnifiedBox
    ? resolveTextboxEffectiveFontSizePt(annot.style.fontSize, annot.style.textScript) * scale
    : isBaseSup || isBaseSub
    ? Math.max(2, baseFontPx * 0.72)
    : baseFontPx;
  const indentPx =
    (annot.style.textIndentLevel ?? 0) *
    (isUnifiedBox ? TEXTBOX_INDENT_STEP_PT : 14) *
    effScale *
    scale;
  const spaceBeforePx = (annot.style.spaceBefore ?? 0) * effScale * scale;
  const spaceAfterPx = (annot.style.spaceAfter ?? 0) * effScale * scale;

  const useFlexVerticalAlign = isUnifiedBox;

  const blockContent = (
    <div
      style={{
        display: 'block',
        width: '100%',
        boxSizing: 'border-box',
        margin: 0,
        marginTop:
          useFlexVerticalAlign && (vAlign === 'middle' || vAlign === 'bottom') ? 'auto' : undefined,
        marginBottom: useFlexVerticalAlign && vAlign === 'middle' ? 'auto' : undefined,
        textAlign: baseAlign,
        fontFamily: resolveCanvasFontFamily(annot.style.fontFamily),
        fontSize: `${effFontPx}px`,
        fontWeight: annot.style.fontWeight || 'normal',
        fontStyle: annot.style.fontStyle || 'normal',
        lineHeight: lh,
        paddingLeft: `${indentPx}px`,
        paddingRight: 0,
        paddingTop: 0,
        paddingBottom: 0,
        whiteSpace: noWrapLine ? 'pre' : 'pre-wrap',
        overflowWrap: noWrapLine ? 'normal' : 'break-word',
        wordBreak: noWrapLine ? 'normal' : 'break-word',
        tabSize: 4,
      }}
    >
      {runLines.map((line, lIdx) => (
        <div
          key={lIdx}
          style={{
            boxSizing: 'content-box',
            minHeight: `${effFontPx * lh}px`,
            paddingTop: spaceBeforePx > 0 ? `${spaceBeforePx}px` : undefined,
            paddingBottom: spaceAfterPx > 0 ? `${spaceAfterPx}px` : undefined,
          }}
        >
          {line.length === 0 ? (
            '\u200B'
          ) : (
            line.map((seg, sIdx) => {
              const eff = { ...annot.style, ...(seg.style || {}) };
              const baseSz = (eff.fontSize || 12) * effScale * scale;
              const isSup = eff.textScript === 'superscript';
              const isSub = eff.textScript === 'subscript';
              const effSz = isUnifiedBox
                ? resolveTextboxEffectiveFontSizePt(eff.fontSize, eff.textScript) * scale
                : isSup || isSub
                ? Math.max(2, baseSz * 0.72)
                : baseSz;
              const decors: string[] = [];
              if (eff.underline) decors.push('underline');
              if (eff.strikethrough) decors.push('line-through');
              return (
                <span
                  key={sIdx}
                  style={{
                    fontFamily: resolveCanvasFontFamily(eff.fontFamily),
                    fontSize: `${effSz}px`,
                    fontWeight: eff.fontWeight || 'normal',
                    fontStyle: eff.fontStyle || 'normal',
                    textDecoration: decors.length > 0 ? decors.join(' ') : undefined,
                    color: eff.textColor || '#0F172A',
                    opacity: eff.textOpacity ?? 1,
                    backgroundColor:
                      eff.textHighlightColor && eff.textHighlightColor !== 'transparent'
                        ? eff.textHighlightColor
                        : undefined,
                    letterSpacing: eff.letterSpacing
                      ? `${eff.letterSpacing * effScale * scale}px`
                      : undefined,
                    wordSpacing: eff.wordSpacing
                      ? `${eff.wordSpacing * effScale * scale}px`
                      : undefined,
                    verticalAlign: isSup ? 'super' : isSub ? 'sub' : undefined,
                    display:
                      eff.charScaleX && eff.charScaleX !== 100 ? 'inline-block' : undefined,
                    transform:
                      eff.charScaleX && eff.charScaleX !== 100
                        ? `scaleX(${eff.charScaleX / 100})`
                        : undefined,
                    transformOrigin: 'left center',
                  }}
                >
                  {seg.text}
                </span>
              );
            })
          )}
        </div>
      ))}
    </div>
  );

  if (useFlexVerticalAlign) {
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          width: '100%',
          height: '100%',
        }}
      >
        {blockContent}
      </div>
    );
  }

  return blockContent;
};

const RichTextInlineEditor: React.FC<RichTextInlineEditorProps> = ({
  annot,
  scale,
  fitScale = 1,
  forceWrap = false,
  isEditing,
  focusNonce,
  restoreFocusNonce = null,
  onCommit,
  onExit,
  onManualEdit,
  onSelectionChange,
  onShortcut,
  onSanitizationNotice,
}) => {
  const editorRef = useRef<HTMLDivElement | null>(null);
  const scrollWrapRef = useRef<HTMLDivElement | null>(null);
  const isComposingRef = useRef(false);
  const suppressSelectionReportRef = useRef(false);
  const lastSelectionRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const pendingRestoreSelRef = useRef<{ start: number; end: number } | null>(null);
  const wasEditingRef = useRef(false);
  const handledFocusNonceRef = useRef<number | null>(null);
  const handledRestoreFocusNonceRef = useRef<number | null>(null);
  const latestTextLenRef = useRef<number>((annot.text || '').length);
  latestTextLenRef.current = (annot.text || '').length;

  const [scrollOverflow, setScrollOverflow] = useState<{ x: boolean; y: boolean }>({
    x: false,
    y: false,
  });
  const noWrapLineForEffect = resolveTextboxNoWrap(annot, forceWrap);

  // Sync focus & caret to end when entering edit mode or receiving an explicit focus request
  useEffect(() => {
    if (!isEditing) {
      wasEditingRef.current = false;
      return;
    }
    const enteredNewly = !wasEditingRef.current;
    const newFocusReq =
      focusNonce !== null && focusNonce !== handledFocusNonceRef.current;
    if (enteredNewly || newFocusReq) {
      wasEditingRef.current = true;
      if (newFocusReq) {
        handledFocusNonceRef.current = focusNonce;
      }
      const endLen = latestTextLenRef.current;
      const initSel = { start: endLen, end: endLen };
      lastSelectionRef.current = initSel;
      pendingRestoreSelRef.current = initSel;
      requestAnimationFrame(() => {
        const el = editorRef.current;
        if (!el) return;
        el.focus();
        setEditableSelectionOffsets(el, initSel.start, initSel.end);
        onSelectionChange({
          annotId: annot.id,
          start: initSel.start,
          end: initSel.end,
        });
      });
    }
  }, [isEditing, focusNonce, annot.id, onSelectionChange]);

  // Restore focus & preserved selection after native toolbar controls (e.g. Font Size <select>)
  useEffect(() => {
    if (!isEditing) return;
    if (
      restoreFocusNonce !== null &&
      restoreFocusNonce !== undefined &&
      restoreFocusNonce !== handledRestoreFocusNonceRef.current
    ) {
      handledRestoreFocusNonceRef.current = restoreFocusNonce;
      requestAnimationFrame(() => {
        const el = editorRef.current;
        if (!el) return;
        const cur = lastSelectionRef.current;
        el.focus();
        setEditableSelectionOffsets(el, cur.start, cur.end);
        onSelectionChange({
          annotId: annot.id,
          start: cur.start,
          end: cur.end,
        });
      });
    }
  }, [isEditing, restoreFocusNonce, annot.id, onSelectionChange]);

  // Track live selection changes while the contentEditable editor holds focus
  useEffect(() => {
    if (!isEditing) return;
    const handleSelChange = () => {
      if (suppressSelectionReportRef.current || isComposingRef.current) return;
      const el = editorRef.current;
      if (!el || document.activeElement !== el) return;
      const offs = getEditableSelectionOffsets(el);
      if (!offs) return;
      lastSelectionRef.current = offs;
      onSelectionChange({
        annotId: annot.id,
        start: offs.start,
        end: offs.end,
      });
    };
    document.addEventListener('selectionchange', handleSelChange);
    return () => document.removeEventListener('selectionchange', handleSelChange);
  }, [isEditing, annot.id, onSelectionChange]);

  // Imperatively build rich-text line/run DOM inside contentEditable and preserve selection
  useLayoutEffect(() => {
    if (!isEditing) return;
    const el = editorRef.current;
    if (!el || isComposingRef.current) return;

    suppressSelectionReportRef.current = true;
    const isUnifiedBox = annot.type === 'textbox' || annot.type === 'callout';
    const lh = isUnifiedBox
      ? resolveTextboxLineHeight(annot.style)
      : annot.style.lineHeight ?? 1;
    const effScale = annot.type === 'typewriter' ? fitScale : 1;
    const spaceBeforePx = (annot.style.spaceBefore ?? 0) * effScale * scale;
    const spaceAfterPx = (annot.style.spaceAfter ?? 0) * effScale * scale;
    const isBaseSup = annot.style.textScript === 'superscript';
    const isBaseSub = annot.style.textScript === 'subscript';
    const baseFontPx = (annot.style.fontSize || 12) * effScale * scale;
    const effFontPx = isUnifiedBox
      ? resolveTextboxEffectiveFontSizePt(annot.style.fontSize, annot.style.textScript) * scale
      : isBaseSup || isBaseSub
      ? Math.max(2, baseFontPx * 0.72)
      : baseFontPx;

    const runs = getAnnotationRuns(annot);
    const runLines = splitRunsIntoLines(runs);
    const frag = document.createDocumentFragment();

    runLines.forEach((line, lIdx) => {
      const lineDiv = document.createElement('div');
      lineDiv.dataset.lineIdx = String(lIdx);
      lineDiv.style.boxSizing = 'content-box';
      lineDiv.style.minHeight = `${effFontPx * lh}px`;
      if (spaceBeforePx > 0) {
        lineDiv.style.paddingTop = `${spaceBeforePx}px`;
      }
      if (spaceAfterPx > 0) {
        lineDiv.style.paddingBottom = `${spaceAfterPx}px`;
      }
      if (line.length === 0) {
        const sentinel = document.createElement('br');
        sentinel.dataset.sentinel = 'true';
        lineDiv.appendChild(sentinel);
      } else {
        line.forEach((seg) => {
          const eff = { ...annot.style, ...(seg.style || {}) };
          const baseSz = (eff.fontSize || 12) * effScale * scale;
          const isSup = eff.textScript === 'superscript';
          const isSub = eff.textScript === 'subscript';
          const effSz = isUnifiedBox
            ? resolveTextboxEffectiveFontSizePt(eff.fontSize, eff.textScript) * scale
            : isSup || isSub
            ? Math.max(2, baseSz * 0.72)
            : baseSz;
          const decors: string[] = [];
          if (eff.underline) decors.push('underline');
          if (eff.strikethrough) decors.push('line-through');

          const span = document.createElement('span');
          span.dataset.runSeg = 'true';
          span.style.fontFamily = resolveCanvasFontFamily(eff.fontFamily);
          span.style.fontSize = `${effSz}px`;
          span.style.fontWeight = eff.fontWeight || 'normal';
          span.style.fontStyle = eff.fontStyle || 'normal';
          if (decors.length > 0) {
            span.style.textDecoration = decors.join(' ');
          }
          span.style.color = eff.textColor || '#0F172A';
          span.style.opacity = String(eff.textOpacity ?? 1);
          if (eff.textHighlightColor && eff.textHighlightColor !== 'transparent') {
            span.style.backgroundColor = eff.textHighlightColor;
          }
          if (eff.letterSpacing) {
            span.style.letterSpacing = `${eff.letterSpacing * effScale * scale}px`;
          }
          if (eff.wordSpacing) {
            span.style.wordSpacing = `${eff.wordSpacing * effScale * scale}px`;
          }
          if (isSup) {
            span.style.verticalAlign = 'super';
          } else if (isSub) {
            span.style.verticalAlign = 'sub';
          }
          if (eff.charScaleX && eff.charScaleX !== 100) {
            span.style.display = 'inline-block';
            span.style.transform = `scaleX(${eff.charScaleX / 100})`;
            span.style.transformOrigin = 'left center';
          }
          span.textContent = seg.text;
          lineDiv.appendChild(span);
        });
      }
      frag.appendChild(lineDiv);
    });

    el.replaceChildren(frag);

    const targetSel = pendingRestoreSelRef.current;
    if (targetSel) {
      pendingRestoreSelRef.current = null;
      if (document.activeElement === el) {
        setEditableSelectionOffsets(el, targetSel.start, targetSel.end);
        lastSelectionRef.current = targetSel;
      }
    } else if (document.activeElement === el) {
      const cur = lastSelectionRef.current;
      setEditableSelectionOffsets(el, cur.start, cur.end);
    }
    suppressSelectionReportRef.current = false;

    const scrollTarget = isUnifiedBox ? scrollWrapRef.current || el : el;
    if (annot.type === 'textbox' && (annot.style.autoGrowRight || annot.style.autoGrowDown)) {
      if (scrollTarget.scrollLeft !== 0) scrollTarget.scrollLeft = 0;
      if (scrollTarget.scrollTop !== 0) scrollTarget.scrollTop = 0;
    } else if (annot.type === 'typewriter') {
      const twRot = normalizeTypewriterRotationDeg(annot.rotation);
      const inlineFree =
        twRot === 90
          ? annot.y + annot.height < 0.996
          : twRot === 180
          ? annot.x > 0.004
          : twRot === 270
          ? annot.y > 0.004
          : annot.x + annot.width < 0.996;
      const blockFree =
        twRot === 90
          ? annot.x > 0.004
          : twRot === 180
          ? annot.y > 0.004
          : twRot === 270
          ? annot.x + annot.width < 0.996
          : annot.y + annot.height < 0.996;
      if (inlineFree && scrollTarget.scrollLeft !== 0) scrollTarget.scrollLeft = 0;
      if (blockFree && scrollTarget.scrollTop !== 0) scrollTarget.scrollTop = 0;
    }
    const hasY = scrollTarget.scrollHeight > scrollTarget.clientHeight + 2;
    const hasX = noWrapLineForEffect && scrollTarget.scrollWidth > scrollTarget.clientWidth + 2;
    setScrollOverflow((prev) =>
      prev.x === hasX && prev.y === hasY ? prev : { x: hasX, y: hasY }
    );
  }, [
    isEditing,
    annot,
    scale,
    fitScale,
    noWrapLineForEffect,
  ]);

  const reportSelection = useCallback(() => {
    const el = editorRef.current;
    if (!el || isComposingRef.current) return;
    const offs = getEditableSelectionOffsets(el);
    if (!offs) return;
    lastSelectionRef.current = offs;
    onSelectionChange({
      annotId: annot.id,
      start: offs.start,
      end: offs.end,
    });
  }, [annot.id, onSelectionChange]);

  const commitEditableDom = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    const rawVal = readPlainTextFromEditable(el);
    const rawSel = getEditableSelectionOffsets(el) || lastSelectionRef.current;
    const san = sanitizeTextForWinAnsiDetailed(rawVal, { preserveTabs: true });
    if (san.changed) {
      const toastMsg = formatSanitizationToast(san);
      if (toastMsg) onSanitizationNotice(toastMsg);
    }
    const cleanText = san.text;
    const nextStart = san.changed
      ? sanitizeTextForWinAnsiDetailed(rawVal.slice(0, rawSel.start), { preserveTabs: true }).text.length
      : Math.min(rawSel.start, cleanText.length);
    const nextEnd = san.changed
      ? sanitizeTextForWinAnsiDetailed(rawVal.slice(0, rawSel.end), { preserveTabs: true }).text.length
      : Math.min(rawSel.end, cleanText.length);
    const nextSel = {
      start: Math.min(nextStart, nextEnd),
      end: Math.max(nextStart, nextEnd),
    };
    lastSelectionRef.current = nextSel;
    pendingRestoreSelRef.current = nextSel;
    onSelectionChange({
      annotId: annot.id,
      start: nextSel.start,
      end: nextSel.end,
    });
    onManualEdit();
    if (annot.runs && annot.runs.length > 0) {
      const updated = updateRunsFromPlainTextDiff(annot, cleanText);
      onCommit(updated.text, updated.runs);
    } else {
      onCommit(cleanText, undefined);
    }
  }, [annot, onCommit, onManualEdit, onSanitizationNotice, onSelectionChange]);

  const applySpliceEdit = useCallback(
    (inserted: string) => {
      const el = editorRef.current;
      const curSel = (el ? getEditableSelectionOffsets(el) : null) || lastSelectionRef.current;
      const prevLen = (annot.text || '').length;
      const lo = Math.max(0, Math.min(prevLen, Math.min(curSel.start, curSel.end)));
      const hi = Math.max(0, Math.min(prevLen, Math.max(curSel.start, curSel.end)));
      const next = spliceTextIntoRuns(annot, lo, hi, inserted);
      const caret = lo + inserted.length;
      const nextSel = { start: caret, end: caret };
      lastSelectionRef.current = nextSel;
      pendingRestoreSelRef.current = nextSel;
      onSelectionChange({
        annotId: annot.id,
        start: caret,
        end: caret,
      });
      onManualEdit();
      onCommit(next.text, next.runs);
    },
    [annot, onCommit, onManualEdit, onSelectionChange]
  );

  if (!isEditing) {
    return <RichTextInlineDisplay annot={annot} scale={scale} fitScale={fitScale} />;
  }

  const isUnifiedBox = annot.type === 'textbox' || annot.type === 'callout';
  const align = annot.style.textAlign || annot.textAlign || 'left';
  const vAlign = annot.style.verticalAlign || 'top';
  const lh = isUnifiedBox
    ? resolveTextboxLineHeight(annot.style)
    : annot.style.lineHeight ?? 1;
  const effScale = annot.type === 'typewriter' ? fitScale : 1;
  const isSup = annot.style.textScript === 'superscript';
  const isSub = annot.style.textScript === 'subscript';
  const baseFontPx = (annot.style.fontSize || 12) * effScale * scale;
  const effFontPx = isUnifiedBox
    ? resolveTextboxEffectiveFontSizePt(annot.style.fontSize, annot.style.textScript) * scale
    : isSup || isSub
    ? Math.max(2, baseFontPx * 0.72)
    : baseFontPx;
  const indentPx =
    (annot.style.textIndentLevel ?? 0) *
    (isUnifiedBox ? TEXTBOX_INDENT_STEP_PT : 14) *
    effScale *
    scale;
  const spaceBeforePx = (annot.style.spaceBefore ?? 0) * effScale * scale;
  const spaceAfterPx = (annot.style.spaceAfter ?? 0) * effScale * scale;
  const noWrapLine = resolveTextboxNoWrap(annot, forceWrap);
  const showPlaceholder = !(annot.text || '').length;
  const placeholderText = annot.type === 'typewriter' ? 'Type' : 'Enter text...';

  const editableEl = (
    <div
      ref={editorRef}
      contentEditable
      suppressContentEditableWarning
      spellCheck={false}
      role="textbox"
      aria-multiline="true"
      data-rich-text-editor="true"
      onInput={() => {
        if (isComposingRef.current) return;
        commitEditableDom();
      }}
      onCompositionStart={() => {
        isComposingRef.current = true;
      }}
      onCompositionEnd={() => {
        isComposingRef.current = false;
        commitEditableDom();
      }}
      onPaste={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const pastedRaw = e.clipboardData?.getData('text/plain') || '';
        const san = sanitizeTextForWinAnsiDetailed(pastedRaw, { preserveTabs: true });
        if (san.changed) {
          const toastMsg = formatSanitizationToast(san);
          if (toastMsg) onSanitizationNotice(toastMsg);
        }
        applySpliceEdit(san.text);
      }}
      onKeyUp={reportSelection}
      onMouseUp={reportSelection}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onBlur={(e) => {
        const related = e.relatedTarget as HTMLElement | null;
        const stayedInRibbon =
          Boolean(
            related?.closest('[data-ribbon-toolbar="true"], [data-ribbon-popover="true"]')
          ) || wasRecentRibbonInteraction(600);
        if (stayedInRibbon) {
          return;
        }
        onSelectionChange(null);
        onExit();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (isComposingRef.current) return;
        const el = editorRef.current;
        if ((e.ctrlKey || e.metaKey) && !e.altKey) {
          const key = e.key.toLowerCase();
          if (key === 'b' || key === 'i' || key === 'u') {
            e.preventDefault();
            const cur = (el ? getEditableSelectionOffsets(el) : null) || lastSelectionRef.current;
            pendingRestoreSelRef.current = cur;
            onShortcut(key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'underline', cur);
            return;
          }
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          applySpliceEdit('\n');
          return;
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          applySpliceEdit('\t');
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          onSelectionChange(null);
          onExit();
        }
      }}
      style={{
        display: 'block',
        width: '100%',
        height: isUnifiedBox ? undefined : '100%',
        minHeight: isUnifiedBox && vAlign === 'top' ? '100%' : `${effFontPx * lh}px`,
        marginTop: isUnifiedBox && (vAlign === 'middle' || vAlign === 'bottom') ? 'auto' : 0,
        marginBottom: isUnifiedBox && vAlign === 'middle' ? 'auto' : 0,
        boxSizing: 'border-box',
        border: 'none',
        outline: 'none',
        background: 'transparent',
        marginLeft: 0,
        marginRight: 0,
        padding: 0,
        paddingLeft: `${indentPx}px`,
        paddingRight: 0,
        paddingTop: 0,
        paddingBottom: 0,
        fontFamily: resolveCanvasFontFamily(annot.style.fontFamily),
        fontSize: `${effFontPx}px`,
        fontWeight: annot.style.fontWeight || 'normal',
        fontStyle: annot.style.fontStyle || 'normal',
        color: annot.style.textColor || '#0F172A',
        opacity: annot.style.textOpacity ?? 1,
        textAlign: align,
        lineHeight: lh,
        whiteSpace: noWrapLine ? 'pre' : 'pre-wrap',
        overflowWrap: noWrapLine ? 'normal' : 'break-word',
        wordBreak: noWrapLine ? 'normal' : 'break-word',
        overflowX: !isUnifiedBox ? (scrollOverflow.x ? 'auto' : 'hidden') : undefined,
        overflowY: !isUnifiedBox ? (scrollOverflow.y ? 'auto' : 'hidden') : undefined,
        tabSize: 4,
        caretColor: annot.style.textColor || '#0F172A',
        cursor: 'text',
        userSelect: 'text',
        WebkitUserSelect: 'text',
      }}
    />
  );

  const placeholderOverlay = showPlaceholder ? (
    <div
      aria-hidden="true"
      className="pointer-events-none select-none"
      style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        justifyContent:
          isUnifiedBox && vAlign === 'middle'
            ? 'center'
            : isUnifiedBox && vAlign === 'bottom'
            ? 'flex-end'
            : 'flex-start',
        paddingLeft: `${indentPx}px`,
        paddingTop: `${spaceBeforePx}px`,
        paddingBottom: spaceAfterPx > 0 ? `${spaceAfterPx}px` : undefined,
        fontFamily: resolveCanvasFontFamily(annot.style.fontFamily),
        fontSize: `${effFontPx}px`,
        fontWeight: annot.style.fontWeight || 'normal',
        fontStyle: annot.style.fontStyle || 'normal',
        lineHeight: lh,
        textAlign: align,
        color: '#94A3B8',
        opacity: 0.75,
        whiteSpace: 'pre',
        overflow: 'hidden',
      }}
    >
      {placeholderText}
    </div>
  ) : null;

  if (isUnifiedBox) {
    return (
      <div
        ref={scrollWrapRef}
        onMouseDown={(e) => {
          e.stopPropagation();
          if (e.target === e.currentTarget) {
            e.preventDefault();
            editorRef.current?.focus();
          }
        }}
        style={{
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          width: '100%',
          height: '100%',
          overflowX: scrollOverflow.x ? 'auto' : 'hidden',
          overflowY: scrollOverflow.y ? 'auto' : 'hidden',
          cursor: 'text',
        }}
      >
        {placeholderOverlay}
        {editableEl}
      </div>
    );
  }

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      {placeholderOverlay}
      {editableEl}
    </div>
  );
};

export const PdfPageCanvas: React.FC<PdfPageCanvasProps> = ({
  pdfDoc,
  pageNumber,
  initialBaseSize,
  scale,
  activeTool,
  activeStyle,
  distanceScale,
  measureSettings,
  activeStamp,
  pendingTypewriterText,
  onConsumePendingTypewriterText,
  focusTextareaRequest,
  restoreRichTextFocusNonce = null,
  onManualTextEdit,
  onCommitStampSize,
  pendingCursorPaste,
  onPlaceCursorPaste,
  annotations,
  selectedAnnotationIds,
  searchMatches,
  activeSearchMatchId,
  ocrBlocks,
  showOcrOverlay,
  docKey = 'default',
  showPostOcrHeadsUp = false,
  detectedRasterLines,
  skipAutoLineDetect = false,
  showRasterLineDebugOverlay = false,
  onPageTriage,
  onDetectedRasterLines,
  globalSnapEnabled,
  toolSnapSettings,
  snapProximity,
  snapOffsetSettings,
  ctrlPressed,
  shiftPressed,
  inspectorPickActive,
  activeDebugHighlight,
  onDebugCanvasPick,
  onSelectAnnotations,
  onAddAnnotation,
  onUpdateAnnotation,
  onBatchUpdateAnnotations,
  onDeleteAnnotation,
  onPageDimensions,
  onAnnotationContextMenu,
  onSnapshotCaptured,
  onTextCopied,
  onRichTextSelectionChange,
  onRichTextShortcut,
  onSanitizationNotice,
  onRenderError,
  onBeginAnnotationEdit,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const reportedRenderErrorDocRef = useRef<PDFDocumentProxy | null>(null);
  const onRenderErrorRef = useRef(onRenderError);
  const onSanitizationNoticeRef = useRef(onSanitizationNotice);
  const onPageTriageRef = useRef(onPageTriage);
  const onDetectedRasterLinesRef = useRef(onDetectedRasterLines);
  const hasCachedRasterLinesRef = useRef<boolean>(detectedRasterLines !== undefined);
  const skipAutoLineDetectRef = useRef<boolean>(skipAutoLineDetect);
  onRenderErrorRef.current = onRenderError;
  onSanitizationNoticeRef.current = onSanitizationNotice;
  onPageTriageRef.current = onPageTriage;
  onDetectedRasterLinesRef.current = onDetectedRasterLines;
  hasCachedRasterLinesRef.current = detectedRasterLines !== undefined;
  skipAutoLineDetectRef.current = skipAutoLineDetect;

  const [baseSize, setBaseSize] = useState<{ width: number; height: number }>(
    initialBaseSize || { width: 612, height: 792 }
  );
  const [textSpans, setTextSpans] = useState<TextSpanItem[]>([]);
  const [baseSnapTargets, setBaseSnapTargets] = useState<PageSnapTargets>(EMPTY_TARGETS);
  const [editingAnnotId, setEditingAnnotId] = useState<string | null>(null);
  const [hoveredAnnotId, setHoveredAnnotId] = useState<string | null>(null);
  const [isTextSelectingInHand, setIsTextSelectingInHand] = useState<boolean>(false);

  const [snapGuides, setSnapGuides] = useState<SnapGuideLine[]>([]);
  const [cursorPt, setCursorPt] = useState<{ xPt: number; yPt: number } | null>(null);

  const [drawDraft, setDrawDraft] = useState<
    | {
        kind: 'box';
        tool: ToolId;
        startXPt: number;
        startYPt: number;
        curXPt: number;
        curYPt: number;
        xPt: number;
        yPt: number;
        wPt: number;
        hPt: number;
      }
    | {
        kind: 'line';
        tool: ToolId;
        x1Pt: number;
        y1Pt: number;
        x2Pt: number;
        y2Pt: number;
      }
    | {
        kind: 'marquee';
        startXPt: number;
        startYPt: number;
        curXPt: number;
        curYPt: number;
      }
    | null
  >(null);

  const dragActionRef = useRef<{
    kind: 'move' | 'resize';
    targetId: string;
    handle?: HandleDir;
    startXPt: number;
    startYPt: number;
    origById: Record<string, PdfAnnotation>;
    hasRecordedHistory: boolean;
  } | null>(null);
  const textEditHistoryRecordedRef = useRef<string | null>(null);

  const pageAnnotations = useMemo(
    () => annotations.filter((a) => a.pageNumber === pageNumber),
    [annotations, pageNumber]
  );

  const pageSearchMatches = useMemo(
    () => searchMatches.filter((m) => m.pageNumber === pageNumber),
    [searchMatches, pageNumber]
  );

  const allPageOcrBlocks = useMemo(
    () => ocrBlocks.filter((b) => b.pageNumber === pageNumber),
    [ocrBlocks, pageNumber]
  );

  const pageOcrHighlightBlocks = useMemo(
    () => (showPostOcrHeadsUp || showOcrOverlay ? allPageOcrBlocks : []),
    [allPageOcrBlocks, showPostOcrHeadsUp, showOcrOverlay]
  );

  const { ocrSpans: ocrTextSpans, suppressedNativeKeys } = useMemo(() => {
    if (allPageOcrBlocks.length === 0) {
      return { ocrSpans: [] as SelectableTextSpan[], suppressedNativeKeys: new Set<string>() };
    }
    const measureCanvas = document.createElement('canvas');
    const measureCtx = measureCanvas.getContext('2d');
    const measureTextWidthPt = (text: string, fontSizePt: number): number => {
      if (!measureCtx) return text.length * fontSizePt * 0.52;
      const measureFontPx = Math.max(8, fontSizePt * 2);
      measureCtx.font = `${measureFontPx}px sans-serif`;
      return (measureCtx.measureText(text).width * fontSizePt) / measureFontPx;
    };

    return buildNormalizedOcrTextLayout({
      blocks: allPageOcrBlocks,
      pageNumber,
      pageWidthPt: Math.max(1, baseSize.width),
      pageHeightPt: Math.max(1, baseSize.height),
      nativeTextSpans: textSpans,
      measureTextWidthPt,
    });
  }, [allPageOcrBlocks, baseSize.height, baseSize.width, pageNumber, textSpans]);

  const visibleNativeSpans = useMemo<TextSpanItem[]>(() => {
    const filtered =
      suppressedNativeKeys.size > 0
        ? textSpans.filter((sp) => !suppressedNativeKeys.has(sp.key))
        : textSpans;
    if (filtered.length === 0) return filtered;
    if (filtered.length === 1) {
      return [{ ...filtered[0], lineIdx: 0 }];
    }

    const safeW = Math.max(1, baseSize.width);
    const safeH = Math.max(1, baseSize.height);
    const out: TextSpanItem[] = [];
    let nativeLineIdx = 0;

    for (let i = 0; i < filtered.length; i++) {
      const cur = filtered[i];
      out.push({ ...cur, lineIdx: nativeLineIdx });
      if (i + 1 >= filtered.length) continue;

      const next = filtered[i + 1];
      const curTopPt = (cur.topPct / 100) * safeH;
      const nextTopPt = (next.topPct / 100) * safeH;
      const minFontPt = Math.min(cur.fontSizePt, next.fontSizePt);
      const sameHorizontalLine =
        Math.abs(cur.angleDeg) < 15 &&
        Math.abs(next.angleDeg) < 15 &&
        Math.abs(curTopPt - nextTopPt) <= Math.max(3, minFontPt * 0.55);

      if (sameHorizontalLine) {
        const curLeftPt = (cur.leftPct / 100) * safeW;
        const nextLeftPt = (next.leftPct / 100) * safeW;
        const curWidthPt = ((cur.widthPct ?? 0) / 100) * safeW;
        const curRightPt = curLeftPt + curWidthPt;
        const gapPt = nextLeftPt - curRightPt;
        if (
          gapPt >= Math.max(0.8, minFontPt * 0.12) &&
          !/\s$/.test(cur.str) &&
          !/^\s/.test(next.str) &&
          !/^[,.;:!?%)\]}]/.test(next.str)
        ) {
          out.push({
            key: `${cur.key}-sp`,
            str: ' ',
            leftPct: Math.min(100, cur.leftPct + (cur.widthPct ?? 0)),
            topPct: cur.topPct,
            fontSizePt: 1,
            scaleX: 1,
            angleDeg: 0,
            lineIdx: nativeLineIdx,
            isSeparator: true,
          });
        }
      } else if (cur.hasEOL || Math.abs(nextTopPt - curTopPt) > Math.max(4, minFontPt * 0.6)) {
        out.push({
          key: `${cur.key}-eol`,
          str: '\n',
          leftPct: Math.min(100, cur.leftPct + (cur.widthPct ?? 0)),
          topPct: cur.topPct,
          fontSizePt: 1,
          scaleX: 1,
          angleDeg: 0,
          lineIdx: nativeLineIdx,
          isSeparator: true,
          isLineBreak: true,
        });
        nativeLineIdx++;
      }
    }

    return out;
  }, [textSpans, suppressedNativeKeys, baseSize.width, baseSize.height]);

  const selectedSet = useMemo(() => new Set(selectedAnnotationIds), [selectedAnnotationIds]);

  const isArmedSavedText =
    activeTool === 'typewriter' && pendingTypewriterText !== null && pendingTypewriterText.length > 0;
  const isArmedStampPlacement = activeTool === 'stamp' || activeTool === 'signature';
  const isArmedCursorPaste = Boolean(pendingCursorPaste);
  const isCreationOrPlacementTool =
    activeTool !== 'hand' && activeTool !== 'annot-select' && activeTool !== 'text-select';

  const shouldBypassAnnotationHit = useCallback(
    (annot: PdfAnnotation): boolean => {
      if (isArmedCursorPaste) return true;
      if (isArmedSavedText) return true;
      if (activeTool === 'typewriter') {
        // Plain Typewriter: allow selecting/editing existing typewriter & textbox annotations,
        // while bypassing shapes/highlights/lines/stamps so text can be placed over them cleanly.
        return annot.type !== 'typewriter' && annot.type !== 'textbox';
      }
      if (isCreationOrPlacementTool) return true;
      return false;
    },
    [isArmedCursorPaste, isArmedSavedText, activeTool, isCreationOrPlacementTool]
  );

  const rawHoverGlowReactId = useId();
  const hoverGlowFilterId = `hez-hover-glow-${rawHoverGlowReactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const targetsWithRaster = useMemo(() => {
    if (!detectedRasterLines || detectedRasterLines.length === 0) return baseSnapTargets;
    return {
      ...baseSnapTargets,
      vectorLines: deduplicateVectorLineSnapTargets([
        ...baseSnapTargets.vectorLines,
        ...detectedRasterLines,
      ]),
    };
  }, [baseSnapTargets, detectedRasterLines]);

  const effectiveTargets = useMemo(() => {
    return augmentSnapTargetsWithAnnotations(
      targetsWithRaster,
      pageAnnotations,
      pageNumber,
      baseSize.width,
      baseSize.height,
      selectedAnnotationIds
    );
  }, [targetsWithRaster, pageAnnotations, pageNumber, baseSize.width, baseSize.height, selectedAnnotationIds]);

  const hoveredSvgGlow = useMemo(() => {
    if (!hoveredAnnotId) return null;
    const hovered = pageAnnotations.find((a) => a.id === hoveredAnnotId);
    if (!hovered || shouldBypassAnnotationHit(hovered) || !isSvgHoverGlowAnnotation(hovered.type)) {
      return null;
    }
    return getAnnotationHoverGlowMetrics(hovered, scale, 'svg');
  }, [hoveredAnnotId, pageAnnotations, shouldBypassAnnotationHit, scale]);

  const handledCanvasFocusReqNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (
      focusTextareaRequest &&
      focusTextareaRequest.nonce !== handledCanvasFocusReqNonceRef.current &&
      pageAnnotations.some((a) => a.id === focusTextareaRequest.annotId)
    ) {
      handledCanvasFocusReqNonceRef.current = focusTextareaRequest.nonce;
      setEditingAnnotId(focusTextareaRequest.annotId);
    }
  }, [focusTextareaRequest, pageAnnotations]);

  // Exit editing cleanly if pointerdown lands outside the edited box and outside ribbon/popovers
  useEffect(() => {
    if (!editingAnnotId) return;
    const handleWindowPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('[data-ribbon-toolbar="true"], [data-ribbon-popover="true"]')) {
        return;
      }
      if (target.closest(`[data-rich-text-editing-annot="${editingAnnotId}"]`)) {
        return;
      }
      onRichTextSelectionChange(null);
      setEditingAnnotId(null);
    };
    window.addEventListener('pointerdown', handleWindowPointerDown, true);
    return () => window.removeEventListener('pointerdown', handleWindowPointerDown, true);
  }, [editingAnnotId, onRichTextSelectionChange]);

  // Clear stale editing state if annotation disappeared, unmounted, or cursor placement took over
  useEffect(() => {
    if (!editingAnnotId) return;
    const editing = pageAnnotations.find((a) => a.id === editingAnnotId);
    const keepInlineTextEdit =
      !isArmedCursorPaste &&
      !isArmedSavedText &&
      !isArmedStampPlacement &&
      (activeTool === 'hand' ||
        activeTool === 'annot-select' ||
        activeTool === 'text-select' ||
        activeTool === 'typewriter' ||
        activeTool === 'textbox' ||
        activeTool === 'callout');
    if (!editing || !keepInlineTextEdit) {
      setEditingAnnotId(null);
    }
  }, [
    editingAnnotId,
    pageAnnotations,
    isArmedCursorPaste,
    isArmedSavedText,
    isArmedStampPlacement,
    activeTool,
  ]);

  useEffect(() => {
    if (!hoveredAnnotId) return;
    const hovered = pageAnnotations.find((a) => a.id === hoveredAnnotId);
    if (!hovered || shouldBypassAnnotationHit(hovered)) {
      setHoveredAnnotId(null);
    }
  }, [hoveredAnnotId, pageAnnotations, shouldBypassAnnotationHit]);

  useEffect(() => () => setHoveredAnnotId(null), []);

  const lastFittedEditAnnotIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!editingAnnotId) {
      textEditHistoryRecordedRef.current = null;
      lastFittedEditAnnotIdRef.current = null;
      return;
    }
    if (lastFittedEditAnnotIdRef.current === editingAnnotId) return;
    const editing = pageAnnotations.find((a) => a.id === editingAnnotId);
    if (!editing || baseSize.width <= 0 || baseSize.height <= 0) return;
    lastFittedEditAnnotIdRef.current = editingAnnotId;
    if (editing.type === 'typewriter' && !editing.typewriterShrinkToFit) {
      const fitPatch = computeTypewriterFitBoxPatch(editing, baseSize.width, baseSize.height);
      if (fitPatch) {
        onUpdateAnnotation(editing.id, fitPatch, { skipHistory: true });
      }
    }
  }, [editingAnnotId, pageAnnotations, baseSize.width, baseSize.height, onUpdateAnnotation]);

  // Load PDF page metadata, text layer spans, and snap targets
  useEffect(() => {
    let cancelled = false;
    let pageRef: PDFPageProxy | null = null;

    async function loadPageMeta() {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        pageRef = page;

        const baseVp = page.getViewport({ scale: 1 });
        setBaseSize({ width: baseVp.width, height: baseVp.height });
        onPageDimensions(pageNumber, baseVp.width, baseVp.height, page.rotate || 0);

        const [textContent, extractedTargets] = await Promise.all([
          page.getTextContent(),
          extractPageSnapTargets(page).catch(() => EMPTY_TARGETS),
        ]);
        if (cancelled) return;

        setBaseSnapTargets(extractedTargets);

        const measureCanvas = document.createElement('canvas');
        const measureCtx = measureCanvas.getContext('2d');
        const nextSpans: TextSpanItem[] = [];

        textContent.items.forEach((item, idx) => {
          if (!('str' in item) || !item.str) return;
          const tx = pdfjsLib.Util.transform(baseVp.transform, item.transform);
          const fontHeight = Math.max(4, Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]));
          const angleDeg = (Math.atan2(tx[1], tx[0]) * 180) / Math.PI;
          const leftPt = tx[4];
          const topPt = tx[5] - fontHeight * 0.85;

          let scaleX = 1;
          if (measureCtx && item.width > 0) {
            measureCtx.font = `${fontHeight}px sans-serif`;
            const measured = measureCtx.measureText(item.str).width;
            if (measured > 0.5) {
              scaleX = item.width / measured;
            }
          }

          const clampedScaleX = Math.max(0.2, Math.min(12, scaleX));
          const fallbackWidthPt = measureCtx
            ? measureCtx.measureText(item.str).width * clampedScaleX
            : item.str.length * fontHeight * 0.52;
          const renderedWidthPt = item.width > 0 ? item.width : fallbackWidthPt;

          nextSpans.push({
            key: `span-${pageNumber}-${idx}`,
            str: item.str,
            leftPct: (leftPt / Math.max(1, baseVp.width)) * 100,
            topPct: (topPt / Math.max(1, baseVp.height)) * 100,
            fontSizePt: fontHeight,
            scaleX: clampedScaleX,
            angleDeg: Number.isFinite(angleDeg) ? angleDeg : 0,
            widthPct: (renderedWidthPt / Math.max(1, baseVp.width)) * 100,
            hasEOL: Boolean('hasEOL' in item && item.hasEOL),
          });
        });

        setTextSpans(nextSpans);

        // Triage & size-gated background raster line detection (auto-run only <= 9" x 14.5")
        const engine = getOcrGeometryEngine();
        const triage = await engine.triagePage(page);
        if (cancelled) return;
        onPageTriageRef.current?.(triage);

        if (
          !skipAutoLineDetectRef.current &&
          !hasCachedRasterLinesRef.current &&
          triage.autoLineDetectEligible &&
          triage.hasImages &&
          (!triage.hasNativeText || extractedTargets.vectorLines.length === 0)
        ) {
          const lineAbort = new AbortController();
          try {
            const lines = await engine.detectLines({
              docKey,
              page,
              signal: lineAbort.signal,
            });
            if (!cancelled) {
              onDetectedRasterLinesRef.current?.(pageNumber, lines);
            }
          } catch {
            // non-fatal if page navigated away or worker cancelled
          }
        }
      } catch (err) {
        if (!cancelled) {
          console.error(`Failed loading page ${pageNumber} metadata:`, err);
        }
      }
    }

    void loadPageMeta();
    return () => {
      cancelled = true;
      try {
        pageRef?.cleanup();
      } catch {
        // ignore
      }
    };
  }, [pdfDoc, pageNumber, docKey, onPageDimensions]);

  // Render PDF canvas at requested zoom + DPR
  useEffect(() => {
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    const notifyRenderProblem = (message: string) => {
      if (reportedRenderErrorDocRef.current === pdfDoc) return;
      reportedRenderErrorDocRef.current = pdfDoc;
      if (onRenderErrorRef.current) {
        onRenderErrorRef.current(pageNumber, message);
      } else {
        onSanitizationNoticeRef.current(message);
      }
    };

    async function renderPageCanvas() {
      const canvas = canvasRef.current;
      if (!canvas) return;
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        let opList: Awaited<ReturnType<PDFPageProxy['getOperatorList']>> | null = null;
        try {
          opList = await page.getOperatorList();
        } catch (opErr) {
          if (!cancelled) {
            const opMsg = opErr instanceof Error ? opErr.message : String(opErr);
            console.error(`Operator list decode error on page ${pageNumber}:`, opErr);
            notifyRenderProblem(`Page ${pageNumber} failed to decode content: ${opMsg}`);
          }
        }
        if (cancelled) return;

        const baseVp = page.getViewport({ scale: 1 });
        const dpr = Math.min(2.5, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
        // Cap canvas pixel area safely for extreme zoom levels
        const rawRenderScale = scale * dpr;
        const maxDim = Math.max(baseVp.width, baseVp.height);
        const safeRenderScale =
          maxDim * rawRenderScale > 4800 ? 4800 / Math.max(1, maxDim) : rawRenderScale;

        const renderVp = page.getViewport({ scale: safeRenderScale });
        canvas.width = Math.max(1, Math.round(renderVp.width));
        canvas.height = Math.max(1, Math.round(renderVp.height));

        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        renderTask = page.render({
          canvas,
          canvasContext: ctx,
          viewport: renderVp,
        });
        await renderTask.promise;
        if (cancelled) return;

        const hasImagePaintOp = Boolean(
          opList?.fnArray.some(
            (fn) =>
              fn === pdfjsLib.OPS.paintImageXObject ||
              fn === pdfjsLib.OPS.paintImageXObjectRepeat ||
              fn === pdfjsLib.OPS.paintImageMaskXObject ||
              fn === pdfjsLib.OPS.paintImageMaskXObjectGroup ||
              fn === pdfjsLib.OPS.paintImageMaskXObjectRepeat
          )
        );

        if (hasImagePaintOp && isCanvasCompletelyBlankWhite(ctx, canvas.width, canvas.height)) {
          const warnMsg = `Page ${pageNumber} image stream (JBIG2/CCITT/JPX) rendered blank.`;
          console.warn(warnMsg);
          notifyRenderProblem(warnMsg);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!cancelled && !/cancelled/i.test(msg)) {
          console.error(`PDF canvas render failed on page ${pageNumber}:`, err);
          notifyRenderProblem(`Page ${pageNumber} failed to render: ${msg}`);
        }
      }
    }

    void renderPageCanvas();
    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        // ignore
      }
    };
  }, [pdfDoc, pageNumber, scale]);

  const widthPx = Math.max(1, baseSize.width * scale);
  const heightPx = Math.max(1, baseSize.height * scale);

  const clientToPt = useCallback(
    (clientX: number, clientY: number) => {
      const el = containerRef.current;
      if (!el) return { xPt: 0, yPt: 0 };
      const rect = el.getBoundingClientRect();
      const xPt = Math.max(0, Math.min(baseSize.width, (clientX - rect.left) / Math.max(0.01, scale)));
      const yPt = Math.max(0, Math.min(baseSize.height, (clientY - rect.top) / Math.max(0.01, scale)));
      return { xPt, yPt };
    },
    [baseSize.width, baseSize.height, scale]
  );

  // Live hover ghost preview for Typewriter and Stamp/Signature tools
  const typewriterPreview = useMemo(() => {
    if (
      activeTool !== 'typewriter' ||
      !cursorPt ||
      drawDraft ||
      dragActionRef.current ||
      pendingCursorPaste ||
      inspectorPickActive
    ) {
      return null;
    }
    const cfg = resolveEffectiveSnapConfig({
      tool: 'typewriter',
      settingsMap: toolSnapSettings,
      globalSnapEnabled,
      ctrlPressed,
      shiftPressed,
    });
    return solveSmartTypewriterSnap({
      rawXPt: cursorPt.xPt,
      rawYPt: cursorPt.yPt,
      pageWidthPt: baseSize.width,
      pageHeightPt: baseSize.height,
      scale,
      fontSizePt: activeStyle.fontSize || 12,
      fontFamily: activeStyle.fontFamily,
      fontWeight: activeStyle.fontWeight,
      fontStyle: activeStyle.fontStyle,
      lineHeight: activeStyle.lineHeight ?? 1,
      spaceBefore: activeStyle.spaceBefore,
      spaceAfter: activeStyle.spaceAfter,
      charScaleX: activeStyle.charScaleX,
      letterSpacing: activeStyle.letterSpacing,
      wordSpacing: activeStyle.wordSpacing,
      baselinePaddingPct: activeStyle.baselinePaddingPct ?? DEFAULT_TYPEWRITER_BASELINE_PAD_PCT,
      customPlaceholderText: pendingTypewriterText || undefined,
      strokeWidth: activeStyle.strokeWidth,
      targets: effectiveTargets,
      useBaseline: cfg.snapBaseline,
      useBelowText: cfg.snapBelowText,
      useTopOfText: cfg.snapTopOfText,
      useLineSnap: cfg.lineSnap,
      useHorizontalLines: cfg.snapHorizontalLines,
      useCellCenter: cfg.snapCellCenter,
      smartAlign: cfg.smartAlign,
      proximity: snapProximity,
      snapOffsetSettings,
    });
  }, [
    activeTool,
    cursorPt,
    drawDraft,
    pendingCursorPaste,
    inspectorPickActive,
    toolSnapSettings,
    globalSnapEnabled,
    ctrlPressed,
    shiftPressed,
    baseSize.width,
    baseSize.height,
    scale,
    activeStyle,
    pendingTypewriterText,
    effectiveTargets,
    snapProximity,
    snapOffsetSettings,
  ]);

  const stampPreview = useMemo(() => {
    if (
      (activeTool !== 'stamp' && activeTool !== 'signature') ||
      !activeStamp ||
      !cursorPt ||
      drawDraft ||
      dragActionRef.current ||
      pendingCursorPaste ||
      inspectorPickActive
    ) {
      return null;
    }
    const cfg = resolveEffectiveSnapConfig({
      tool: activeTool,
      settingsMap: toolSnapSettings,
      globalSnapEnabled,
      ctrlPressed,
      shiftPressed,
    });
    const baseW =
      activeStamp.defaultWidthPt ||
      (activeStamp.kind === 'checkmark' ? 22 : activeStamp.kind === 'symbol-stamp' ? 36 : 130);
    const baseH =
      activeStamp.defaultHeightPt ||
      (activeStamp.kind === 'checkmark' ? 22 : activeStamp.kind === 'symbol-stamp' ? 36 : 44);
    const effAutoShrink = activeStamp.autoShrink ?? true;
    const effAutoExpand = Boolean(activeStamp.autoExpand);

    const isSymbolStamp = activeStamp.kind === 'symbol-stamp';
    const cellCenterOffsetX = isSymbolStamp ? (activeStamp.cellCenterOffsetX ?? 0.5) : 0.5;
    const cellCenterOffsetY = isSymbolStamp ? (activeStamp.cellCenterOffsetY ?? 0.5) : 0.5;

    const resolvedWritingLineOffsetY =
      activeStamp.writingLineOffsetY ??
      (activeStamp.kind === 'text-stamp'
        ? 0.68
        : activeStamp.kind === 'symbol-stamp'
        ? 1.0
        : 0.85);
    const isTextStamp = activeStamp.kind === 'text-stamp';

    return solveSmartStampSnap({
      rawXPt: cursorPt.xPt,
      rawYPt: cursorPt.yPt,
      pageWidthPt: baseSize.width,
      pageHeightPt: baseSize.height,
      scale,
      baseWidthPt: baseW,
      baseHeightPt: baseH,
      writingLineOffsetY: resolvedWritingLineOffsetY,
      centerOffsetX: activeStamp.centerOffsetX ?? 0.5,
      cellCenterOffsetX,
      cellCenterOffsetY,
      ...(isTextStamp
        ? {
            isTextStamp: true,
            snapWritingLine: activeStamp.snapWritingLine !== false,
            snapBorders:
              activeStamp.snapBorders ??
              Boolean(
                activeStamp.borderColor !== 'transparent' &&
                  (activeStamp.borderOpacity ?? 1) > 0 &&
                  (activeStamp.borderWidth ?? 2) > 0
              ),
            borderSnapAlign: activeStamp.borderSnapAlign ?? 'center',
            borderWidthPt:
              activeStamp.borderColor === 'transparent' || (activeStamp.borderOpacity ?? 1) <= 0
                ? 0
                : activeStamp.borderWidth ?? 2,
          }
        : {}),
      autoShrink: effAutoShrink,
      autoExpand: effAutoExpand,
      targets: effectiveTargets,
      useBaseline: cfg.snapBaseline,
      useBelowText: cfg.snapBelowText,
      useTopOfText: cfg.snapTopOfText,
      useLineSnap: cfg.lineSnap,
      useHorizontalLines: cfg.snapHorizontalLines,
      useCellCenter: cfg.snapCellCenter,
      smartAlign: cfg.smartAlign,
      proximity: snapProximity,
      snapOffsetSettings,
    });
  }, [
    activeTool,
    activeStamp,
    cursorPt,
    drawDraft,
    pendingCursorPaste,
    inspectorPickActive,
    toolSnapSettings,
    globalSnapEnabled,
    ctrlPressed,
    shiftPressed,
    baseSize.width,
    baseSize.height,
    scale,
    effectiveTargets,
    snapProximity,
    snapOffsetSettings,
  ]);

  // Helper to commit text selection copy or highlight in text layer
  const handleTextLayerMouseUp = useCallback(() => {
    setIsTextSelectingInHand(false);
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const textLayerEl = textLayerRef.current;
    const containerEl = containerRef.current;
    if (!textLayerEl || !containerEl) return;

    const range = sel.getRangeAt(0);
    if (!textLayerEl.contains(range.commonAncestorContainer)) return;

    const normalizedSel = extractNormalizedTextLayerSelection(sel);
    const selectedText = (normalizedSel ?? sel.toString()).trim();
    if (!selectedText) return;

    if (activeTool === 'highlight') {
      const containerRect = containerEl.getBoundingClientRect();
      const rawRects = Array.from(range.getClientRects()).filter(
        (r) => r.width > 1 && r.height > 2
      );
      if (rawRects.length === 0) return;

      // Merge rects on the same visual line
      const sorted = rawRects
        .map((r) => ({
          x: Math.max(0, (r.left - containerRect.left) / Math.max(1, widthPx)),
          y: Math.max(0, (r.top - containerRect.top) / Math.max(1, heightPx)),
          width: Math.min(1, r.width / Math.max(1, widthPx)),
          height: Math.min(1, r.height / Math.max(1, heightPx)),
        }))
        .sort((a, b) => a.y - b.y || a.x - b.x);

      const merged: Array<{ x: number; y: number; width: number; height: number }> = [];
      for (const r of sorted) {
        const last = merged[merged.length - 1];
        const horizontalSameLine =
          last &&
          Math.abs(last.y - r.y) < Math.max(last.height, r.height) * 0.45 &&
          r.x <= last.x + last.width + 0.015;
        const verticalSameLine =
          last &&
          r.height > r.width * 1.5 &&
          last.height > last.width * 1.5 &&
          Math.abs(last.x - r.x) < Math.max(last.width, r.width) * 0.45 &&
          Math.abs(last.width - r.width) < Math.max(last.width, r.width) * 0.4 &&
          r.y <= last.y + last.height + 0.015 &&
          r.y + r.height >= last.y;
        if (horizontalSameLine || verticalSameLine) {
          const minX = Math.min(last.x, r.x);
          const maxX = Math.max(last.x + last.width, r.x + r.width);
          const minY = Math.min(last.y, r.y);
          const maxY = Math.max(last.y + last.height, r.y + r.height);
          last.x = minX;
          last.y = minY;
          last.width = maxX - minX;
          last.height = maxY - minY;
        } else {
          merged.push({ ...r });
        }
      }

      const minX = Math.min(...merged.map((m) => m.x));
      const minY = Math.min(...merged.map((m) => m.y));
      const maxX = Math.max(...merged.map((m) => m.x + m.width));
      const maxY = Math.max(...merged.map((m) => m.y + m.height));

      const id = `hl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      onAddAnnotation({
        id,
        type: 'highlight',
        pageNumber,
        x: minX,
        y: minY,
        width: Math.max(0.005, maxX - minX),
        height: Math.max(0.005, maxY - minY),
        rects: merged,
        text: selectedText,
        style: { ...activeStyle },
        createdAt: Date.now(),
      });
      onSelectAnnotations([id]);
      sel.removeAllRanges();
      return;
    }
  }, [
    activeTool,
    activeStyle,
    heightPx,
    onAddAnnotation,
    onSelectAnnotations,
    pageNumber,
    widthPx,
  ]);

  const handleTextLayerCopy = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      const sel = window.getSelection();
      const normalizedText = extractNormalizedTextLayerSelection(sel);
      if (normalizedText === null || normalizedText.trim().length === 0) return;

      e.preventDefault();
      e.stopPropagation();
      if (e.clipboardData) {
        e.clipboardData.setData('text/plain', normalizedText);
        e.clipboardData.setData('text/html', buildCleanClipboardHtml(normalizedText));
      }
      onTextCopied?.(normalizedText);
    },
    [onTextCopied]
  );

  // Global window pointer move/up during drag, resize, or shape creation
  useEffect(() => {
    const handleWindowPointerMove = (e: PointerEvent) => {
      const { xPt, yPt } = clientToPt(e.clientX, e.clientY);

      if (dragActionRef.current) {
        const drag = dragActionRef.current;
        const primary = drag.origById[drag.targetId];
        if (!primary) return;

        const dxPt = xPt - drag.startXPt;
        const dyPt = yPt - drag.startYPt;

        if (!drag.hasRecordedHistory && Math.hypot(dxPt, dyPt) < 0.25) {
          return;
        }

        const draggedIds = Object.keys(drag.origById);

        if (drag.kind === 'move') {
          const origXPt = primary.x * baseSize.width;
          const origYPt = primary.y * baseSize.height;
          const origWPt = primary.width * baseSize.width;
          const origHPt = primary.height * baseSize.height;
          const candXPt = primary.horizontalCenterLocked ? origXPt : origXPt + dxPt;
          const candYPt = origYPt + dyPt;

          let snappedXPt = candXPt;
          let snappedYPt = candYPt;
          let nextGuides: SnapGuideLine[] = [];

          const snapTargets = augmentSnapTargetsWithAnnotations(
            targetsWithRaster,
            pageAnnotations,
            pageNumber,
            baseSize.width,
            baseSize.height,
            draggedIds
          );

          if (primary.type === 'line' || primary.type === 'arrow' || primary.type === 'distance') {
            const origX2Pt = (primary.x2 ?? primary.x + primary.width) * baseSize.width;
            const origY2Pt = (primary.y2 ?? primary.y + primary.height) * baseSize.height;
            const spanX = origX2Pt - origXPt;
            const spanY = origY2Pt - origYPt;
            snappedXPt = Math.max(0, Math.min(baseSize.width - Math.max(0, spanX), candXPt));
            snappedYPt = Math.max(0, Math.min(baseSize.height - Math.max(0, spanY), candYPt));
          } else {
            const cfg = resolveEffectiveSnapConfig({
              tool: primary.type,
              settingsMap: toolSnapSettings,
              globalSnapEnabled,
              ctrlPressed: e.ctrlKey,
              shiftPressed: e.shiftKey,
            });
            const thickOff = getToolBorderOffsetPt(primary.type, primary.style.strokeWidth ?? 1, scale);

            if (primary.type === 'typewriter') {
              const twSize = resolveTypewriterLocalSizePt(
                primary,
                baseSize.width,
                baseSize.height
              );
              const moveFitScale = computeTypewriterFitScale(
                primary,
                twSize.localWidthPt,
                twSize.localHeightPt
              );
              const res = solveTextAnnotationMoveSnap({
                xPt: candXPt,
                yPt: candYPt,
                wPt: origWPt,
                hPt: origHPt,
                fontSizePt: (primary.style.fontSize || 12) * moveFitScale,
                fontFamily: primary.style.fontFamily,
                fontWeight: primary.style.fontWeight,
                fontStyle: primary.style.fontStyle,
                lineHeight: primary.style.lineHeight ?? 1,
                spaceBefore: (primary.style.spaceBefore ?? 0) * moveFitScale,
                baselinePaddingPct:
                  primary.style.baselinePaddingPct ?? DEFAULT_TYPEWRITER_BASELINE_PAD_PCT,
                textAlign: primary.style.textAlign || primary.textAlign || 'left',
                pageWidthPt: baseSize.width,
                pageHeightPt: baseSize.height,
                scale,
                targets: snapTargets,
                useBaseline: cfg.snapBaseline,
                useBelowText: cfg.snapBelowText,
                useTopOfText: cfg.snapTopOfText,
                useLineSnap: cfg.lineSnap,
                useHorizontalLines: cfg.snapHorizontalLines,
                useCellCenter: cfg.snapCellCenter,
                smartAlign: cfg.smartAlign,
                thicknessOffsetPt: thickOff,
                proximity: snapProximity,
                snapOffsetSettings,
              });
              snappedXPt = res.xPt;
              snappedYPt = res.yPt;
              nextGuides = res.guides;
            } else if (primary.type === 'signature' || primary.type === 'image-stamp') {
              const res = solveStampMoveSnap({
                xPt: candXPt,
                yPt: candYPt,
                wPt: origWPt,
                hPt: origHPt,
                writingLineOffsetY: primary.writingLineOffsetY ?? 0.85,
                centerOffsetX: primary.centerOffsetX ?? 0.5,
                pageWidthPt: baseSize.width,
                pageHeightPt: baseSize.height,
                scale,
                targets: snapTargets,
                useBaseline: cfg.snapBaseline,
                useBelowText: cfg.snapBelowText,
                useTopOfText: cfg.snapTopOfText,
                useLineSnap: cfg.lineSnap,
                useHorizontalLines: cfg.snapHorizontalLines,
                useCellCenter: cfg.snapCellCenter,
                proximity: snapProximity,
                snapOffsetSettings,
              });
              snappedXPt = res.xPt;
              snappedYPt = res.yPt;
              nextGuides = res.guides;
            } else {
              const borderInsetPt =
                primary.type === 'textbox'
                  ? getBorderBoxCenterInsetPt('textbox', primary.style, scale)
                  : 0;
              const res = solveBoxMoveSnap({
                xPt: candXPt,
                yPt: candYPt,
                wPt: origWPt,
                hPt: origHPt,
                pageWidthPt: baseSize.width,
                pageHeightPt: baseSize.height,
                scale,
                targets: snapTargets,
                useBaseline: cfg.snapBaseline,
                useBelowText: cfg.snapBelowText,
                useTopOfText: cfg.snapTopOfText,
                useLineSnap: cfg.lineSnap,
                useUnderscoreLines: cfg.snapUnderscoreLines,
                thicknessOffsetPt: thickOff,
                borderInsetPt,
                proximity: snapProximity,
              });
              snappedXPt = res.xPt;
              snappedYPt = res.yPt;
              nextGuides = res.guides;
            }
          }

          if (primary.horizontalCenterLocked) {
            snappedXPt = origXPt;
            nextGuides = nextGuides.filter((g) => !(g.x1Pt === g.x2Pt));
          }

          setSnapGuides(nextGuides);
          const appliedDxNorm = (snappedXPt - origXPt) / Math.max(1, baseSize.width);
          const appliedDyNorm = (snappedYPt - origYPt) / Math.max(1, baseSize.height);

          const updates: Array<{ id: string; patch: Partial<PdfAnnotation> }> = [];
          Object.values(drag.origById).forEach((orig) => {
            const nextX = orig.horizontalCenterLocked
              ? Math.max(0, Math.min(1 - orig.width, (1 - orig.width) / 2))
              : Math.max(0, Math.min(1 - orig.width, orig.x + appliedDxNorm));
            const nextY = Math.max(0, Math.min(1 - orig.height, orig.y + appliedDyNorm));
            const actualDxNorm = nextX - orig.x;
            const actualDyNorm = nextY - orig.y;
            const patch: Partial<PdfAnnotation> = {
              x: nextX,
              y: nextY,
            };
            if (orig.x2 !== undefined && orig.y2 !== undefined) {
              patch.x2 = Math.max(0, Math.min(1, orig.x2 + appliedDxNorm));
              patch.y2 = Math.max(0, Math.min(1, orig.y2 + appliedDyNorm));
            }
            if (orig.pointerX !== undefined && orig.pointerY !== undefined) {
              patch.pointerX = Math.max(0, Math.min(1, orig.pointerX + appliedDxNorm));
              patch.pointerY = Math.max(0, Math.min(1, orig.pointerY + appliedDyNorm));
            }
            if (orig.rects && orig.rects.length > 0) {
              patch.rects = orig.rects.map((r) => ({
                ...r,
                x: Math.max(0, Math.min(1 - r.width, r.x + actualDxNorm)),
                y: Math.max(0, Math.min(1 - r.height, r.y + actualDyNorm)),
              }));
            }
            if (orig.inkPaths && orig.inkPaths.length > 0) {
              patch.inkPaths = orig.inkPaths.map((path) =>
                path.map((pt) => ({
                  x: Math.max(0, Math.min(1, pt.x + actualDxNorm)),
                  y: Math.max(0, Math.min(1, pt.y + actualDyNorm)),
                }))
              );
            }
            updates.push({ id: orig.id, patch });
          });

          if (!drag.hasRecordedHistory) {
            onBeginAnnotationEdit?.();
            drag.hasRecordedHistory = true;
          }

          if (updates.length === 1) {
            onUpdateAnnotation(updates[0].id, updates[0].patch, { skipHistory: true });
          } else if (updates.length > 1) {
            onBatchUpdateAnnotations(updates, { skipHistory: true });
          }
          return;
        }

        // Resize handle interaction
        const handle = drag.handle;
        if (!handle) return;
        const snapTargets = augmentSnapTargetsWithAnnotations(
          baseSnapTargets,
          pageAnnotations,
          pageNumber,
          baseSize.width,
          baseSize.height,
          [primary.id]
        );
        const cfg = resolveEffectiveSnapConfig({
          tool: primary.type,
          settingsMap: toolSnapSettings,
          globalSnapEnabled,
          ctrlPressed: e.ctrlKey,
          shiftPressed: e.shiftKey,
        });
        const thickOff = getToolBorderOffsetPt(primary.type, primary.style.strokeWidth ?? 1, scale);

        if (handle === 'p1' || handle === 'p2') {
          const anchorXPt =
            handle === 'p1'
              ? (primary.x2 ?? primary.x + primary.width) * baseSize.width
              : primary.x * baseSize.width;
          const anchorYPt =
            handle === 'p1'
              ? (primary.y2 ?? primary.y + primary.height) * baseSize.height
              : primary.y * baseSize.height;
          const res = solveLineEndpointSnap({
            anchorXPt,
            anchorYPt,
            rawXPt: xPt,
            rawYPt: yPt,
            pageWidthPt: baseSize.width,
            pageHeightPt: baseSize.height,
            scale,
            targets: snapTargets,
            useBaseline: cfg.snapBaseline,
            useBelowText: cfg.snapBelowText,
            useTopOfText: cfg.snapTopOfText,
            useLineSnap: cfg.lineSnap,
            useUnderscoreLines: cfg.snapUnderscoreLines,
            angleSnap: cfg.angleSnap,
            angleStep: cfg.angleStep,
            thicknessOffsetPt: thickOff,
            proximity: snapProximity,
          });
          setSnapGuides(res.guides);
          const nx = res.xPt / Math.max(1, baseSize.width);
          const ny = res.yPt / Math.max(1, baseSize.height);
          const nextX = handle === 'p1' ? nx : primary.x;
          const nextY = handle === 'p1' ? ny : primary.y;
          const nextX2 = handle === 'p2' ? nx : (primary.x2 ?? primary.x + primary.width);
          const nextY2 = handle === 'p2' ? ny : (primary.y2 ?? primary.y + primary.height);
          if (!drag.hasRecordedHistory) {
            onBeginAnnotationEdit?.();
            drag.hasRecordedHistory = true;
          }
          onUpdateAnnotation(
            primary.id,
            {
              x: nextX,
              y: nextY,
              x2: nextX2,
              y2: nextY2,
              width: Math.max(0.005, Math.abs(nextX2 - nextX)),
              height: Math.max(0.005, Math.abs(nextY2 - nextY)),
            },
            { skipHistory: true }
          );
          return;
        }

        if (handle === 'ptr') {
          const ptSnap = solvePointSnap({
            rawXPt: xPt,
            rawYPt: yPt,
            pageWidthPt: baseSize.width,
            pageHeightPt: baseSize.height,
            scale,
            targets: snapTargets,
            useBaseline: cfg.snapBaseline,
            useBelowText: cfg.snapBelowText,
            useTopOfText: cfg.snapTopOfText,
            useLineSnap: cfg.lineSnap,
            useUnderscoreLines: cfg.snapUnderscoreLines,
            thicknessOffsetPt: 0,
            proximity: snapProximity,
            emitPointGuide: true,
          });
          setSnapGuides(ptSnap.guides);
          if (!drag.hasRecordedHistory) {
            onBeginAnnotationEdit?.();
            drag.hasRecordedHistory = true;
          }
          onUpdateAnnotation(
            primary.id,
            {
              pointerX: ptSnap.xPt / Math.max(1, baseSize.width),
              pointerY: ptSnap.yPt / Math.max(1, baseSize.height),
            },
            { skipHistory: true }
          );
          return;
        }

        if (primary.type === 'typewriter') {
          const twRot = normalizeTypewriterRotationDeg(primary.rotation);
          const isQuarter = twRot === 90 || twRot === 270;
          const snapInline = isQuarter
            ? handle.includes('n') || handle.includes('s')
            : handle.includes('e') || handle.includes('w');
          const ptSnap = snapInline
            ? solvePointSnap({
                rawXPt: xPt,
                rawYPt: yPt,
                pageWidthPt: baseSize.width,
                pageHeightPt: baseSize.height,
                scale,
                targets: snapTargets,
                useBaseline: cfg.snapBaseline,
                useBelowText: cfg.snapBelowText,
                useTopOfText: cfg.snapTopOfText,
                useLineSnap: cfg.lineSnap,
                useUnderscoreLines: cfg.snapUnderscoreLines,
                thicknessOffsetPt: thickOff,
                proximity: snapProximity,
                snapX: !isQuarter,
                snapY: isQuarter,
              })
            : null;
          setSnapGuides(ptSnap ? ptSnap.guides : []);
          const twPatch = computeTypewriterResizePatch(primary, {
            handle,
            dxPt,
            dyPt,
            snappedXPt: ptSnap && !isQuarter ? ptSnap.xPt : null,
            snappedYPt: ptSnap && isQuarter ? ptSnap.yPt : null,
            pageWidthPt: baseSize.width,
            pageHeightPt: baseSize.height,
          });
          if (!drag.hasRecordedHistory) {
            onBeginAnnotationEdit?.();
            drag.hasRecordedHistory = true;
          }
          onUpdateAnnotation(primary.id, twPatch, { skipHistory: true });
          return;
        }

        const ox1 = primary.x * baseSize.width;
        const oy1 = primary.y * baseSize.height;
        const ox2 = (primary.x + primary.width) * baseSize.width;
        const oy2 = (primary.y + primary.height) * baseSize.height;
        const borderInsetPt =
          primary.type === 'textbox'
            ? getBorderBoxCenterInsetPt('textbox', primary.style, scale)
            : 0;
        const snapXDir = handle.includes('w') ? 1 : handle.includes('e') ? -1 : 0;
        const snapYDir = handle.includes('n') ? 1 : handle.includes('s') ? -1 : 0;

        const ptSnap = solvePointSnap({
          rawXPt: xPt + snapXDir * borderInsetPt,
          rawYPt: yPt + snapYDir * borderInsetPt,
          pageWidthPt: baseSize.width,
          pageHeightPt: baseSize.height,
          scale,
          targets: snapTargets,
          useBaseline: cfg.snapBaseline,
          useBelowText: cfg.snapBelowText,
          useTopOfText: cfg.snapTopOfText,
          useLineSnap: cfg.lineSnap,
          useUnderscoreLines: cfg.snapUnderscoreLines,
          thicknessOffsetPt: thickOff,
          proximity: snapProximity,
          snapX: handle.includes('e') || handle.includes('w'),
          snapY: handle.includes('n') || handle.includes('s'),
        });
        setSnapGuides(ptSnap.guides);

        let left = ox1;
        let right = ox2;
        let top = oy1;
        let bottom = oy2;
        if (handle.includes('w')) left = Math.min(ox2 - 8, ptSnap.xPt - borderInsetPt);
        if (handle.includes('e')) right = Math.max(ox1 + 8, ptSnap.xPt + borderInsetPt);
        if (handle.includes('n')) top = Math.min(oy2 - 8, ptSnap.yPt - borderInsetPt);
        if (handle.includes('s')) bottom = Math.max(oy1 + 8, ptSnap.yPt + borderInsetPt);

        let wPt = Math.max(8, right - left);
        let hPt = Math.max(8, bottom - top);

        if (
          cfg.circleSnap &&
          (primary.type === 'rect' || primary.type === 'oval' || primary.type === 'textbox')
        ) {
          const isCorner =
            handle === 'nw' || handle === 'ne' || handle === 'sw' || handle === 'se';
          const isHorzEdge = handle === 'e' || handle === 'w';
          let side = isCorner ? Math.max(wPt, hPt) : isHorzEdge ? wPt : hPt;
          const maxWAvail = handle.includes('w') ? right : baseSize.width - left;
          const maxHAvail = handle.includes('n') ? bottom : baseSize.height - top;
          const maxSideAvail = Math.max(8, Math.min(maxWAvail, maxHAvail));
          side = Math.max(8, Math.min(side, maxSideAvail));
          if (isCorner) {
            if (handle.includes('w')) left = right - side;
            if (handle.includes('n')) top = bottom - side;
          } else if (isHorzEdge) {
            if (handle === 'w') left = right - side;
          } else {
            if (handle === 'n') top = bottom - side;
          }
          wPt = side;
          hPt = side;
        } else if (
          (primary.type === 'signature' || primary.type === 'image-stamp') &&
          (handle === 'nw' || handle === 'ne' || handle === 'sw' || handle === 'se')
        ) {
          const aspect = Math.max(0.05, primary.width * baseSize.width) / Math.max(0.05, primary.height * baseSize.height);
          hPt = Math.max(8, wPt / aspect);
          if (handle.includes('n')) top = bottom - hPt;
        }

        if (!drag.hasRecordedHistory) {
          onBeginAnnotationEdit?.();
          drag.hasRecordedHistory = true;
        }
        const newXNorm = Math.max(0, left / Math.max(1, baseSize.width));
        const newYNorm = Math.max(0, top / Math.max(1, baseSize.height));
        const newWNorm = Math.min(1, wPt / Math.max(1, baseSize.width));
        const newHNorm = Math.min(1, hPt / Math.max(1, baseSize.height));
        const resizePatch: Partial<PdfAnnotation> = {
          x: newXNorm,
          y: newYNorm,
          width: newWNorm,
          height: newHNorm,
          ...(primary.type === 'textbox' && cfg.circleSnap ? { squareWrap: true } : {}),
        };
        if (primary.rects && primary.rects.length > 0) {
          const oldW = Math.max(1e-6, primary.width);
          const oldH = Math.max(1e-6, primary.height);
          resizePatch.rects = primary.rects.map((r) => ({
            x: newXNorm + ((r.x - primary.x) / oldW) * newWNorm,
            y: newYNorm + ((r.y - primary.y) / oldH) * newHNorm,
            width: Math.max(0.002, (r.width / oldW) * newWNorm),
            height: Math.max(0.002, (r.height / oldH) * newHNorm),
          }));
        }
        if (primary.inkPaths && primary.inkPaths.length > 0) {
          const oldW = Math.max(1e-6, primary.width);
          const oldH = Math.max(1e-6, primary.height);
          resizePatch.inkPaths = primary.inkPaths.map((path) =>
            path.map((pt) => ({
              x: newXNorm + ((pt.x - primary.x) / oldW) * newWNorm,
              y: newYNorm + ((pt.y - primary.y) / oldH) * newHNorm,
            }))
          );
        }
        onUpdateAnnotation(primary.id, resizePatch, { skipHistory: true });
        return;
      }

      if (!drawDraft) return;

      if (drawDraft.kind === 'marquee') {
        setDrawDraft((prev) =>
          prev && prev.kind === 'marquee' ? { ...prev, curXPt: xPt, curYPt: yPt } : prev
        );
        return;
      }

      const cfg = resolveEffectiveSnapConfig({
        tool: drawDraft.tool,
        settingsMap: toolSnapSettings,
        globalSnapEnabled,
        ctrlPressed: e.ctrlKey,
        shiftPressed: e.shiftKey,
      });
      const thickOff = getToolBorderOffsetPt(drawDraft.tool, activeStyle.strokeWidth ?? 1, scale);

      if (drawDraft.kind === 'line') {
        const res = solveLineEndpointSnap({
          anchorXPt: drawDraft.x1Pt,
          anchorYPt: drawDraft.y1Pt,
          rawXPt: xPt,
          rawYPt: yPt,
          pageWidthPt: baseSize.width,
          pageHeightPt: baseSize.height,
          scale,
          targets: effectiveTargets,
          useBaseline: cfg.snapBaseline,
          useBelowText: cfg.snapBelowText,
          useTopOfText: cfg.snapTopOfText,
          useLineSnap: cfg.lineSnap,
          useUnderscoreLines: cfg.snapUnderscoreLines,
          angleSnap: cfg.angleSnap,
          angleStep: cfg.angleStep,
          thicknessOffsetPt: thickOff,
          proximity: snapProximity,
        });
        setSnapGuides(res.guides);
        setDrawDraft((prev) =>
          prev && prev.kind === 'line' ? { ...prev, x2Pt: res.xPt, y2Pt: res.yPt } : prev
        );
        return;
      }

      if (drawDraft.kind === 'box') {
        const res = solvePointSnap({
          rawXPt: xPt,
          rawYPt: yPt,
          pageWidthPt: baseSize.width,
          pageHeightPt: baseSize.height,
          scale,
          targets: effectiveTargets,
          useBaseline: cfg.snapBaseline,
          useBelowText: cfg.snapBelowText,
          useTopOfText: cfg.snapTopOfText,
          useLineSnap: cfg.lineSnap,
          useUnderscoreLines: cfg.snapUnderscoreLines,
          thicknessOffsetPt: thickOff,
          proximity: snapProximity,
        });
        setSnapGuides(res.guides);

        const tbInsetPt =
          drawDraft.tool === 'textbox'
            ? getBorderBoxCenterInsetPt('textbox', activeStyle, scale)
            : 0;
        let rx = Math.min(drawDraft.startXPt, res.xPt) - tbInsetPt;
        let ry = Math.min(drawDraft.startYPt, res.yPt) - tbInsetPt;
        let rw = Math.abs(res.xPt - drawDraft.startXPt) + tbInsetPt * 2;
        let rh = Math.abs(res.yPt - drawDraft.startYPt) + tbInsetPt * 2;
        if (
          cfg.circleSnap &&
          (drawDraft.tool === 'rect' || drawDraft.tool === 'oval' || drawDraft.tool === 'textbox')
        ) {
          const side = Math.max(rw, rh);
          rx =
            res.xPt < drawDraft.startXPt
              ? drawDraft.startXPt + tbInsetPt - side
              : drawDraft.startXPt - tbInsetPt;
          ry =
            res.yPt < drawDraft.startYPt
              ? drawDraft.startYPt + tbInsetPt - side
              : drawDraft.startYPt - tbInsetPt;
          rw = side;
          rh = side;
        }
        setDrawDraft((prev) =>
          prev && prev.kind === 'box'
            ? {
                ...prev,
                curXPt: res.xPt,
                curYPt: res.yPt,
                xPt: Math.max(0, rx),
                yPt: Math.max(0, ry),
                wPt: rw,
                hPt: rh,
              }
            : prev
        );
      }
    };

    const handleWindowPointerUp = (e: PointerEvent) => {
      if (dragActionRef.current) {
        const drag = dragActionRef.current;
        if (drag.kind === 'resize') {
          const updated = pageAnnotations.find((a) => a.id === drag.targetId);
          if (updated && updated.stampId) {
            onCommitStampSize(
              updated.stampId,
              Math.max(8, updated.width * baseSize.width),
              Math.max(6, updated.height * baseSize.height)
            );
          }
        }
        dragActionRef.current = null;
        setSnapGuides([]);
        return;
      }

      if (!drawDraft) return;
      setSnapGuides([]);

      if (drawDraft.kind === 'marquee') {
        const x1 = Math.min(drawDraft.startXPt, drawDraft.curXPt) / Math.max(1, baseSize.width);
        const y1 = Math.min(drawDraft.startYPt, drawDraft.curYPt) / Math.max(1, baseSize.height);
        const x2 = Math.max(drawDraft.startXPt, drawDraft.curXPt) / Math.max(1, baseSize.width);
        const y2 = Math.max(drawDraft.startYPt, drawDraft.curYPt) / Math.max(1, baseSize.height);
        if (x2 - x1 > 0.005 || y2 - y1 > 0.005) {
          const hitIds = pageAnnotations
            .filter((a) => {
              const ax2 = a.x2 !== undefined ? Math.max(a.x, a.x2) : a.x + a.width;
              const ay2 = a.y2 !== undefined ? Math.max(a.y, a.y2) : a.y + a.height;
              const ax1 = a.x2 !== undefined ? Math.min(a.x, a.x2) : a.x;
              const ay1 = a.y2 !== undefined ? Math.min(a.y, a.y2) : a.y;
              return ax1 <= x2 && ax2 >= x1 && ay1 <= y2 && ay2 >= y1;
            })
            .map((a) => a.id);
          onSelectAnnotations(hitIds);
        }
        setDrawDraft(null);
        return;
      }

      if (drawDraft.kind === 'line') {
        const lenPt = Math.hypot(drawDraft.x2Pt - drawDraft.x1Pt, drawDraft.y2Pt - drawDraft.y1Pt);
        if (lenPt >= 4) {
          const id = `annot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const x = drawDraft.x1Pt / Math.max(1, baseSize.width);
          const y = drawDraft.y1Pt / Math.max(1, baseSize.height);
          const x2 = drawDraft.x2Pt / Math.max(1, baseSize.width);
          const y2 = drawDraft.y2Pt / Math.max(1, baseSize.height);
          const type = drawDraft.tool as 'line' | 'arrow' | 'distance';
          onAddAnnotation({
            id,
            type,
            pageNumber,
            x,
            y,
            x2,
            y2,
            width: Math.max(0.005, Math.abs(x2 - x)),
            height: Math.max(0.005, Math.abs(y2 - y)),
            ...(type === 'distance' ? { distanceScale: { ...distanceScale }, measureSettings: { ...measureSettings } } : {}),
            style: { ...activeStyle },
            createdAt: Date.now(),
          });
          onSelectAnnotations([id]);
        }
        setDrawDraft(null);
        return;
      }

      if (drawDraft.kind === 'box') {
        if (drawDraft.tool === 'snapshot') {
          if (drawDraft.wPt >= 6 && drawDraft.hPt >= 6 && canvasRef.current) {
            const srcCanvas = canvasRef.current;
            const sx = Math.max(0, Math.round((drawDraft.xPt / baseSize.width) * srcCanvas.width));
            const sy = Math.max(0, Math.round((drawDraft.yPt / baseSize.height) * srcCanvas.height));
            const sw = Math.max(1, Math.round((drawDraft.wPt / baseSize.width) * srcCanvas.width));
            const sh = Math.max(1, Math.round((drawDraft.hPt / baseSize.height) * srcCanvas.height));
            const out = document.createElement('canvas');
            out.width = sw;
            out.height = sh;
            const oCtx = out.getContext('2d');
            if (oCtx) {
              oCtx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
              onSnapshotCaptured({
                dataUrl: out.toDataURL('image/png'),
                pdfWidth: drawDraft.wPt,
                pdfHeight: drawDraft.hPt,
              });
            }
          }
          setDrawDraft(null);
          return;
        }

        const isClick =
          Math.abs(drawDraft.curXPt - drawDraft.startXPt) < 6 &&
          Math.abs(drawDraft.curYPt - drawDraft.startYPt) < 6;
        const isTextual =
          drawDraft.tool === 'textbox' ||
          drawDraft.tool === 'callout' ||
          drawDraft.tool === 'form-textfield';

        if (!isClick || isTextual) {
          const upCfg = resolveEffectiveSnapConfig({
            tool: drawDraft.tool,
            settingsMap: toolSnapSettings,
            globalSnapEnabled,
            ctrlPressed: e.ctrlKey,
            shiftPressed: e.shiftKey,
          });
          const isSquareTextboxDrop = drawDraft.tool === 'textbox' && upCfg.circleSnap;
          const wPt = isClick ? (isSquareTextboxDrop ? 80 : 160) : Math.max(12, drawDraft.wPt);
          const hPt = isClick
            ? drawDraft.tool === 'form-textfield'
              ? 24
              : isSquareTextboxDrop
              ? 80
              : 56
            : Math.max(12, drawDraft.hPt);
          const xPt = Math.min(Math.max(0, drawDraft.xPt), Math.max(0, baseSize.width - wPt));
          const yPt = Math.min(Math.max(0, drawDraft.yPt), Math.max(0, baseSize.height - hPt));
          const id = `annot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const normX = xPt / Math.max(1, baseSize.width);
          const normY = yPt / Math.max(1, baseSize.height);
          const normW = wPt / Math.max(1, baseSize.width);
          const normH = hPt / Math.max(1, baseSize.height);

          const newAnnot: PdfAnnotation = {
            id,
            type: drawDraft.tool as PdfAnnotation['type'],
            pageNumber,
            x: normX,
            y: normY,
            width: normW,
            height: normH,
            ...(drawDraft.tool === 'textbox' && upCfg.circleSnap ? { squareWrap: true } : {}),
            ...(drawDraft.tool === 'callout'
              ? {
                  pointerX: Math.max(0, normX - 0.06),
                  pointerY: Math.min(1, normY + normH * 0.5),
                  text: '',
                }
              : isTextual
              ? { text: '' }
              : {}),
            ...(drawDraft.tool === 'form-textfield'
              ? {
                  fieldName: `Field_${Date.now().toString().slice(-4)}`,
                  formField: { multiline: false, shrinkToFit: false },
                }
              : {}),
            style: { ...activeStyle },
            createdAt: Date.now(),
          };
          onAddAnnotation(newAnnot);
          onSelectAnnotations([id]);
          if (drawDraft.tool === 'textbox' || drawDraft.tool === 'callout') {
            setEditingAnnotId(id);
          }
        }
        setDrawDraft(null);
      }
    };

    window.addEventListener('pointermove', handleWindowPointerMove);
    window.addEventListener('pointerup', handleWindowPointerUp);
    return () => {
      window.removeEventListener('pointermove', handleWindowPointerMove);
      window.removeEventListener('pointerup', handleWindowPointerUp);
    };
  }, [
    activeStyle,
    baseSize.height,
    baseSize.width,
    targetsWithRaster,
    clientToPt,
    distanceScale,
    drawDraft,
    effectiveTargets,
    globalSnapEnabled,
    measureSettings,
    onAddAnnotation,
    onBatchUpdateAnnotations,
    onBeginAnnotationEdit,
    onCommitStampSize,
    onSelectAnnotations,
    onSnapshotCaptured,
    onUpdateAnnotation,
    pageAnnotations,
    pageNumber,
    scale,
    snapOffsetSettings,
    snapProximity,
    toolSnapSettings,
  ]);

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;

    const { xPt, yPt } = clientToPt(e.clientX, e.clientY);

    if (inspectorPickActive) {
      e.stopPropagation();
      onDebugCanvasPick(pageNumber, xPt, yPt);
      return;
    }

    if (pendingCursorPaste) {
      e.stopPropagation();
      onPlaceCursorPaste(
        pageNumber,
        xPt / Math.max(1, baseSize.width),
        yPt / Math.max(1, baseSize.height)
      );
      return;
    }

    if (activeTool === 'text-select' || activeTool === 'highlight') {
      return;
    }

    if (activeTool === 'hand') {
      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.closest('.pdf-text-layer span')) {
        setIsTextSelectingInHand(true);
        onSelectAnnotations([]);
        return;
      }
      if (selectedAnnotationIds.length > 0) {
        onSelectAnnotations([]);
      }
      setEditingAnnotId(null);
      return;
    }

    if (activeTool === 'annot-select') {
      e.stopPropagation();
      if (selectedAnnotationIds.length > 0 && !e.shiftKey) {
        onSelectAnnotations([]);
      }
      setEditingAnnotId(null);
      setDrawDraft({
        kind: 'marquee',
        startXPt: xPt,
        startYPt: yPt,
        curXPt: xPt,
        curYPt: yPt,
      });
      return;
    }

    if (activeTool === 'typewriter') {
      e.stopPropagation();
      const cfg = resolveEffectiveSnapConfig({
        tool: 'typewriter',
        settingsMap: toolSnapSettings,
        globalSnapEnabled,
        ctrlPressed: e.ctrlKey,
        shiftPressed: e.shiftKey,
      });
      const res = solveSmartTypewriterSnap({
        rawXPt: xPt,
        rawYPt: yPt,
        pageWidthPt: baseSize.width,
        pageHeightPt: baseSize.height,
        scale,
        fontSizePt: activeStyle.fontSize || 12,
        fontFamily: activeStyle.fontFamily,
        fontWeight: activeStyle.fontWeight,
        fontStyle: activeStyle.fontStyle,
        lineHeight: activeStyle.lineHeight ?? 1,
        spaceBefore: activeStyle.spaceBefore,
        spaceAfter: activeStyle.spaceAfter,
        charScaleX: activeStyle.charScaleX,
        letterSpacing: activeStyle.letterSpacing,
        wordSpacing: activeStyle.wordSpacing,
        baselinePaddingPct: activeStyle.baselinePaddingPct ?? DEFAULT_TYPEWRITER_BASELINE_PAD_PCT,
        customPlaceholderText: pendingTypewriterText || undefined,
        strokeWidth: activeStyle.strokeWidth,
        targets: effectiveTargets,
        useBaseline: cfg.snapBaseline,
        useBelowText: cfg.snapBelowText,
        useTopOfText: cfg.snapTopOfText,
        useLineSnap: cfg.lineSnap,
        useHorizontalLines: cfg.snapHorizontalLines,
        useCellCenter: cfg.snapCellCenter,
        smartAlign: cfg.smartAlign,
        proximity: snapProximity,
        snapOffsetSettings,
      });

      const id = `tw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const textVal = pendingTypewriterText || '';
      const initialHPt = computeTypewriterInitialHeightPt(activeStyle, textVal);
      const initialWPt = textVal
        ? Math.max(24, res.boxWidthPt + Math.max(4, (activeStyle.fontSize || 12) * 0.45))
        : Math.max(24, res.boxWidthPt);
      const snapAlign: 'left' | 'center' | 'right' =
        res.textAlign === 'center' || res.textAlign === 'right' ? res.textAlign : 'left';
      onAddAnnotation({
        id,
        type: 'typewriter',
        pageNumber,
        x: res.boxLeftPt / Math.max(1, baseSize.width),
        y: res.boxTopPt / Math.max(1, baseSize.height),
        width: Math.min(1, initialWPt / Math.max(1, baseSize.width)),
        height: Math.min(1, initialHPt / Math.max(1, baseSize.height)),
        text: textVal,
        textAlign: snapAlign,
        snapAnchorAlign: snapAlign,
        style: {
          ...activeStyle,
          textAlign: snapAlign,
        },
        createdAt: Date.now(),
      });
      onConsumePendingTypewriterText();
      onSelectAnnotations([id]);
      setEditingAnnotId(id);
      return;
    }

    if ((activeTool === 'stamp' || activeTool === 'signature') && activeStamp) {
      e.stopPropagation();
      const cfg = resolveEffectiveSnapConfig({
        tool: activeTool,
        settingsMap: toolSnapSettings,
        globalSnapEnabled,
        ctrlPressed: e.ctrlKey,
        shiftPressed: e.shiftKey,
      });
      const baseW =
        activeStamp.defaultWidthPt ||
        (activeStamp.kind === 'checkmark' ? 22 : activeStamp.kind === 'symbol-stamp' ? 36 : 130);
      const baseH =
        activeStamp.defaultHeightPt ||
        (activeStamp.kind === 'checkmark' ? 22 : activeStamp.kind === 'symbol-stamp' ? 36 : 44);
      const effAutoShrink = activeStamp.autoShrink ?? true;
      const effAutoExpand = Boolean(activeStamp.autoExpand);

      const isSymbolStamp = activeStamp.kind === 'symbol-stamp';
      const cellCenterOffsetX = isSymbolStamp ? (activeStamp.cellCenterOffsetX ?? 0.5) : 0.5;
      const cellCenterOffsetY = isSymbolStamp ? (activeStamp.cellCenterOffsetY ?? 0.5) : 0.5;

      const resolvedWritingLineOffsetY =
        activeStamp.writingLineOffsetY ??
        (activeStamp.kind === 'text-stamp'
          ? 0.68
          : activeStamp.kind === 'symbol-stamp'
          ? 1.0
          : 0.85);
      const isTextStamp = activeStamp.kind === 'text-stamp';

      const res = solveSmartStampSnap({
        rawXPt: xPt,
        rawYPt: yPt,
        pageWidthPt: baseSize.width,
        pageHeightPt: baseSize.height,
        scale,
        baseWidthPt: baseW,
        baseHeightPt: baseH,
        writingLineOffsetY: resolvedWritingLineOffsetY,
        centerOffsetX: activeStamp.centerOffsetX ?? 0.5,
        cellCenterOffsetX,
        cellCenterOffsetY,
        ...(isTextStamp
          ? {
              isTextStamp: true,
              snapWritingLine: activeStamp.snapWritingLine !== false,
              snapBorders:
                activeStamp.snapBorders ??
                Boolean(
                  activeStamp.borderColor !== 'transparent' &&
                    (activeStamp.borderOpacity ?? 1) > 0 &&
                    (activeStamp.borderWidth ?? 2) > 0
                ),
              borderSnapAlign: activeStamp.borderSnapAlign ?? 'center',
              borderWidthPt:
                activeStamp.borderColor === 'transparent' || (activeStamp.borderOpacity ?? 1) <= 0
                  ? 0
                  : activeStamp.borderWidth ?? 2,
            }
          : {}),
        autoShrink: effAutoShrink,
        autoExpand: effAutoExpand,
        targets: effectiveTargets,
        useBaseline: cfg.snapBaseline,
        useBelowText: cfg.snapBelowText,
        useTopOfText: cfg.snapTopOfText,
        useLineSnap: cfg.lineSnap,
        useHorizontalLines: cfg.snapHorizontalLines,
        useCellCenter: cfg.snapCellCenter,
        smartAlign: cfg.smartAlign,
        proximity: snapProximity,
        snapOffsetSettings,
      });

      const id = `stamp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const isSig = activeStamp.kind === 'signature-image';
      const isCheck = activeStamp.kind === 'checkmark';
      onAddAnnotation({
        id,
        type: isCheck ? 'checkmark' : isSig ? 'signature' : 'image-stamp',
        pageNumber,
        x: res.boxLeftPt / Math.max(1, baseSize.width),
        y: res.boxTopPt / Math.max(1, baseSize.height),
        width: res.boxWidthPt / Math.max(1, baseSize.width),
        height: res.boxHeightPt / Math.max(1, baseSize.height),
        imageDataUrl: activeStamp.imageDataUrl,
        stampId: activeStamp.id,
        stampSymbolId: activeStamp.symbolId,
        text: activeStamp.text || activeStamp.label,
        writingLineOffsetY: resolvedWritingLineOffsetY,
        centerOffsetX: activeStamp.centerOffsetX,
        snapAnchorAlign: res.align,
        style: {
          ...activeStyle,
          strokeColor: activeStamp.borderColor || activeStamp.color || activeStyle.strokeColor,
          fillColor: activeStamp.fillColor || 'transparent',
          textColor: activeStamp.textColor || activeStamp.color || activeStyle.textColor,
          borderOpacity: activeStamp.borderOpacity ?? activeStyle.borderOpacity,
          fillOpacity: activeStamp.fillOpacity ?? activeStyle.fillOpacity,
          textOpacity: activeStamp.textOpacity ?? activeStyle.textOpacity,
          strokeWidth: activeStamp.borderWidth ?? activeStyle.strokeWidth,
        },
        createdAt: Date.now(),
      });
      onSelectAnnotations([id]);
      return;
    }

    if (activeTool === 'checkmark') {
      e.stopPropagation();
      const cfg = resolveEffectiveSnapConfig({
        tool: 'checkmark',
        settingsMap: toolSnapSettings,
        globalSnapEnabled,
        ctrlPressed: e.ctrlKey,
        shiftPressed: e.shiftKey,
      });
      const pt = solvePointSnap({
        rawXPt: xPt,
        rawYPt: yPt,
        pageWidthPt: baseSize.width,
        pageHeightPt: baseSize.height,
        scale,
        targets: effectiveTargets,
        useBaseline: cfg.snapBaseline,
        useBelowText: cfg.snapBelowText,
        useTopOfText: cfg.snapTopOfText,
        useLineSnap: cfg.lineSnap,
        useUnderscoreLines: cfg.snapUnderscoreLines,
        thicknessOffsetPt: 0,
        proximity: snapProximity,
      });
      const sizePt = 20;
      const cx = Math.max(0, Math.min(baseSize.width - sizePt, pt.xPt - sizePt / 2));
      const cy = Math.max(0, Math.min(baseSize.height - sizePt, pt.yPt - sizePt / 2));
      const id = `chk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      onAddAnnotation({
        id,
        type: 'checkmark',
        pageNumber,
        x: cx / Math.max(1, baseSize.width),
        y: cy / Math.max(1, baseSize.height),
        width: sizePt / Math.max(1, baseSize.width),
        height: sizePt / Math.max(1, baseSize.height),
        style: { ...activeStyle },
        createdAt: Date.now(),
      });
      onSelectAnnotations([id]);
      return;
    }

    if (LINE_CREATION_TOOLS.has(activeTool)) {
      e.stopPropagation();
      const cfg = resolveEffectiveSnapConfig({
        tool: activeTool,
        settingsMap: toolSnapSettings,
        globalSnapEnabled,
        ctrlPressed: e.ctrlKey,
        shiftPressed: e.shiftKey,
      });
      const thickOff = getToolBorderOffsetPt(activeTool, activeStyle.strokeWidth ?? 1, scale);
      const startSnap = solvePointSnap({
        rawXPt: xPt,
        rawYPt: yPt,
        pageWidthPt: baseSize.width,
        pageHeightPt: baseSize.height,
        scale,
        targets: effectiveTargets,
        useBaseline: cfg.snapBaseline,
        useBelowText: cfg.snapBelowText,
        useTopOfText: cfg.snapTopOfText,
        useLineSnap: cfg.lineSnap,
        useUnderscoreLines: cfg.snapUnderscoreLines,
        thicknessOffsetPt: thickOff,
        proximity: snapProximity,
        emitPointGuide: true,
      });
      setSnapGuides(startSnap.guides);
      setDrawDraft({
        kind: 'line',
        tool: activeTool,
        x1Pt: startSnap.xPt,
        y1Pt: startSnap.yPt,
        x2Pt: startSnap.xPt,
        y2Pt: startSnap.yPt,
      });
      return;
    }

    if (BOX_CREATION_TOOLS.has(activeTool)) {
      e.stopPropagation();
      const cfg = resolveEffectiveSnapConfig({
        tool: activeTool,
        settingsMap: toolSnapSettings,
        globalSnapEnabled,
        ctrlPressed: e.ctrlKey,
        shiftPressed: e.shiftKey,
      });
      const thickOff = getToolBorderOffsetPt(activeTool, activeStyle.strokeWidth ?? 1, scale);
      const startSnap = solvePointSnap({
        rawXPt: xPt,
        rawYPt: yPt,
        pageWidthPt: baseSize.width,
        pageHeightPt: baseSize.height,
        scale,
        targets: effectiveTargets,
        useBaseline: cfg.snapBaseline,
        useBelowText: cfg.snapBelowText,
        useTopOfText: cfg.snapTopOfText,
        useLineSnap: cfg.lineSnap,
        useUnderscoreLines: cfg.snapUnderscoreLines,
        thicknessOffsetPt: thickOff,
        proximity: snapProximity,
      });
      setSnapGuides(startSnap.guides);
      const tbInsetPt =
        activeTool === 'textbox'
          ? getBorderBoxCenterInsetPt('textbox', activeStyle, scale)
          : 0;
      setDrawDraft({
        kind: 'box',
        tool: activeTool,
        startXPt: startSnap.xPt,
        startYPt: startSnap.yPt,
        curXPt: startSnap.xPt,
        curYPt: startSnap.yPt,
        xPt: Math.max(0, startSnap.xPt - tbInsetPt),
        yPt: Math.max(0, startSnap.yPt - tbInsetPt),
        wPt: tbInsetPt * 2,
        hPt: tbInsetPt * 2,
      });
    }
  };

  const startMoveAnnotation = (e: React.PointerEvent, annot: PdfAnnotation) => {
    if (e.button !== 0 || inspectorPickActive || pendingCursorPaste) return;
    if (shouldBypassAnnotationHit(annot)) return;
    if (editingAnnotId === annot.id) return;
    e.stopPropagation();

    let nextSelected: string[];
    if (e.shiftKey) {
      nextSelected = selectedSet.has(annot.id)
        ? selectedAnnotationIds.filter((id) => id !== annot.id)
        : [...selectedAnnotationIds, annot.id];
    } else if (selectedSet.has(annot.id)) {
      nextSelected = selectedAnnotationIds;
    } else {
      nextSelected = [annot.id];
    }
    onSelectAnnotations(nextSelected);

    const { xPt, yPt } = clientToPt(e.clientX, e.clientY);
    const origById: Record<string, PdfAnnotation> = {};
    const activeIds = new Set(nextSelected.length > 0 ? nextSelected : [annot.id]);
    pageAnnotations.forEach((a) => {
      if (activeIds.has(a.id)) {
        origById[a.id] = { ...a, style: { ...a.style } };
      }
    });

    dragActionRef.current = {
      kind: 'move',
      targetId: annot.id,
      startXPt: xPt,
      startYPt: yPt,
      origById,
      hasRecordedHistory: false,
    };
  };

  const startResizeHandle = (e: React.PointerEvent, annot: PdfAnnotation, handle: HandleDir) => {
    if (e.button !== 0 || inspectorPickActive || shouldBypassAnnotationHit(annot)) return;
    e.stopPropagation();
    const { xPt, yPt } = clientToPt(e.clientX, e.clientY);
    dragActionRef.current = {
      kind: 'resize',
      targetId: annot.id,
      handle,
      startXPt: xPt,
      startYPt: yPt,
      origById: { [annot.id]: { ...annot, style: { ...annot.style } } },
      hasRecordedHistory: false,
    };
  };

  const cursorClass = inspectorPickActive || pendingCursorPaste
    ? 'cursor-crosshair'
    : activeTool === 'text-select' || activeTool === 'highlight'
    ? 'cursor-text'
    : activeTool === 'hand'
    ? ''
    : 'cursor-crosshair';

  const textLayerClassNames = [
    'pdf-text-layer',
    activeTool === 'hand' ? 'hand-mode' : '',
    activeTool === 'highlight' ? 'highlight-mode' : '',
    isTextSelectingInHand ? 'selecting' : '',
    hoveredAnnotId ? 'annot-hover' : '',
    Boolean(pendingCursorPaste) ||
    (activeTool !== 'hand' && activeTool !== 'text-select' && activeTool !== 'highlight')
      ? 'disabled'
      : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={containerRef}
      data-page-number={pageNumber}
      className={`relative bg-white shadow-md select-none ${cursorClass}`}
      style={{
        width: `${widthPx}px`,
        height: `${heightPx}px`,
        isolation: 'isolate',
      }}
      onPointerDown={handleCanvasPointerDown}
      onPointerMove={(e) => {
        const pt = clientToPt(e.clientX, e.clientY);
        setCursorPt(pt);
      }}
      onPointerLeave={() => {
        setCursorPt(null);
        setHoveredAnnotId(null);
      }}
      onKeyDown={(e) => {
        if (
          (e.key === 'Delete' || e.key === 'Backspace') &&
          !editingAnnotId &&
          selectedAnnotationIds.length === 1 &&
          selectedSet.has(selectedAnnotationIds[0])
        ) {
          const activeEl = document.activeElement as HTMLElement | null;
          const activeTag = activeEl?.tagName;
          if (activeTag !== 'INPUT' && activeTag !== 'TEXTAREA' && !activeEl?.isContentEditable) {
            e.preventDefault();
            onDeleteAnnotation(selectedAnnotationIds[0]);
          }
        }
      }}
    >
      {/* 1. PDF Raster Canvas */}
      <canvas
        ref={canvasRef}
        className="block w-full h-full pointer-events-none"
        style={{ width: `${widthPx}px`, height: `${heightPx}px` }}
      />

      {/* 2. Search Match & Post-OCR Heads-Up Overlays */}
      {pageSearchMatches.map((m) => {
        const isActive = m.id === activeSearchMatchId;
        return (
          <div
            key={m.id}
            data-search-match-id={m.id}
            className="absolute pointer-events-none rounded-[2px]"
            style={{
              left: `${m.x * 100}%`,
              top: `${m.y * 100}%`,
              width: `${m.width * 100}%`,
              height: `${m.height * 100}%`,
              backgroundColor: isActive ? 'rgba(249, 115, 22, 0.45)' : 'rgba(250, 204, 21, 0.35)',
              outline: isActive ? '2px solid #EA580C' : undefined,
              zIndex: BASE_TIER_Z.CANVAS.SEARCH_MATCH,
            }}
          />
        );
      })}

      {pageOcrHighlightBlocks.map((b) => (
        <div
          key={b.id}
          title={b.text}
          className="absolute pointer-events-none rounded-[2px] border border-amber-500/65 bg-amber-300/30"
          style={{
            left: `${b.x * 100}%`,
            top: `${b.y * 100}%`,
            width: `${b.width * 100}%`,
            height: `${b.height * 100}%`,
            zIndex: BASE_TIER_Z.CANVAS.OCR_BLOCK,
          }}
        />
      ))}

      {/* 3. Selectable Native + OCR Text Layer */}
      <div
        ref={textLayerRef}
        className={textLayerClassNames}
        style={
          {
            zIndex: BASE_TIER_Z.CANVAS.TEXT_LAYER,
            '--hl-selection-bg': activeStyle.fillColor || 'rgba(255, 237, 0, 0.55)',
          } as React.CSSProperties
        }
        onMouseUp={handleTextLayerMouseUp}
        onCopy={handleTextLayerCopy}
      >
        {visibleNativeSpans.map((sp) =>
          sp.isSeparator || sp.isLineBreak ? (
            <span
              key={sp.key}
              aria-hidden={sp.isLineBreak ? 'true' : undefined}
              data-text-separator={sp.isLineBreak ? 'newline' : 'space'}
              style={{
                left: `${sp.leftPct}%`,
                top: `${sp.topPct}%`,
                fontSize: '1px',
                whiteSpace: 'pre',
                opacity: 0,
                pointerEvents: 'none',
              }}
            >
              {sp.str}
            </span>
          ) : (
            <span
              key={sp.key}
              data-text-span="native"
              data-page-number={pageNumber}
              data-line-idx={sp.lineIdx}
              style={{
                left: `${sp.leftPct}%`,
                top: `${sp.topPct}%`,
                fontSize: `${sp.fontSizePt * scale}px`,
                fontFamily: 'sans-serif',
                transform: `scaleX(${sp.scaleX})${sp.angleDeg ? ` rotate(${sp.angleDeg}deg)` : ''}`,
              }}
            >
              {sp.str}
            </span>
          )
        )}
        {ocrTextSpans.map((sp) =>
          sp.isSeparator || sp.isLineBreak ? (
            <span
              key={sp.key}
              aria-hidden={sp.isLineBreak ? 'true' : undefined}
              data-ocr-separator={sp.isLineBreak ? 'newline' : 'space'}
              style={{
                left: `${sp.leftPct}%`,
                top: `${sp.topPct}%`,
                fontSize: '1px',
                whiteSpace: 'pre',
                opacity: 0,
                pointerEvents: 'none',
              }}
            >
              {sp.str}
            </span>
          ) : (
            <span
              key={sp.key}
              data-text-span="ocr"
              data-page-number={pageNumber}
              data-line-idx={sp.lineIdx}
              data-join-next={sp.joinNextCleanly ? 'clean' : undefined}
              style={{
                left: `${sp.leftPct}%`,
                top: `${sp.topPct}%`,
                fontSize: `${sp.fontSizePt * scale}px`,
                fontFamily: 'sans-serif',
                transform: `scaleX(${sp.scaleX})${sp.angleDeg ? ` rotate(${sp.angleDeg}deg)` : ''}`,
              }}
            >
              {sp.str}
            </span>
          )
        )}
      </div>

      {/* 4. Vector Annotations SVG Layer (preserves annotations[] / reorderAnnotations order) */}
      <svg
        width={widthPx}
        height={heightPx}
        viewBox={`0 0 ${widthPx} ${heightPx}`}
        className="absolute inset-0 pointer-events-none overflow-visible"
        style={{ zIndex: BASE_TIER_Z.CANVAS.VECTOR_ANNOTATIONS }}
      >
        {hoveredSvgGlow && (
          <defs>
            <filter
              id={hoverGlowFilterId}
              filterUnits="userSpaceOnUse"
              x={-hoveredSvgGlow.svgFilterPadPx}
              y={-hoveredSvgGlow.svgFilterPadPx}
              width={widthPx + hoveredSvgGlow.svgFilterPadPx * 2}
              height={heightPx + hoveredSvgGlow.svgFilterPadPx * 2}
            >
              <feGaussianBlur
                in="SourceGraphic"
                stdDeviation={hoveredSvgGlow.svgBlurStdDevPx}
              />
            </filter>
          </defs>
        )}
        {pageAnnotations.map((annot) => {
          const isHovered = hoveredAnnotId === annot.id && !shouldBypassAnnotationHit(annot);
          const x = annot.x * widthPx;
          const y = annot.y * heightPx;
          const w = annot.width * widthPx;
          const h = annot.height * heightPx;
          const opacity = annot.style.opacity ?? 1;
          const borderOp = (annot.style.borderOpacity ?? 1) * opacity;
          const stroke = annot.style.strokeColor && annot.style.strokeColor !== 'transparent'
            ? annot.style.strokeColor
            : 'none';
          const fill = annot.style.fillColor && annot.style.fillColor !== 'transparent'
            ? annot.style.fillColor
            : 'none';
          const sw = (annot.style.strokeWidth ?? 2) * scale;
          const dashArr = getStrokeDashArray(annot.style.lineStyle, sw);
          const glow = isHovered ? getAnnotationHoverGlowMetrics(annot, scale, 'svg') : null;
          const glowStrokes = glow ? getSvgHoverGlowStrokeProps(glow) : null;
          const glowFilterUrl = `url(#${hoverGlowFilterId})`;

          if (annot.type === 'highlight' || annot.type === 'area-highlight') {
            const hlFill = fill === 'none' ? '#FFED00' : fill;
            const hlOp = Math.min(0.45, (annot.style.fillOpacity ?? 0.85) * opacity);
            if (annot.rects && annot.rects.length > 0) {
              return (
                <g key={annot.id}>
                  {glowStrokes && (
                    <g filter={glowFilterUrl}>
                      {annot.rects.map((r, idx) => (
                        <React.Fragment key={`hl-glow-${idx}`}>
                          <rect
                            x={r.x * widthPx}
                            y={r.y * heightPx}
                            width={Math.max(2, r.width * widthPx)}
                            height={Math.max(2, r.height * heightPx)}
                            strokeLinejoin="round"
                            {...glowStrokes.outer}
                          />
                          <rect
                            x={r.x * widthPx}
                            y={r.y * heightPx}
                            width={Math.max(2, r.width * widthPx)}
                            height={Math.max(2, r.height * heightPx)}
                            strokeLinejoin="round"
                            {...glowStrokes.inner}
                          />
                        </React.Fragment>
                      ))}
                    </g>
                  )}
                  {annot.rects.map((r, idx) => (
                    <rect
                      key={idx}
                      x={r.x * widthPx}
                      y={r.y * heightPx}
                      width={Math.max(2, r.width * widthPx)}
                      height={Math.max(2, r.height * heightPx)}
                      fill={hlFill}
                      opacity={hlOp}
                    />
                  ))}
                </g>
              );
            }
            return (
              <g key={annot.id}>
                {glowStrokes && (
                  <g filter={glowFilterUrl}>
                    <rect
                      x={x}
                      y={y}
                      width={Math.max(2, w)}
                      height={Math.max(2, h)}
                      strokeLinejoin="round"
                      {...glowStrokes.outer}
                    />
                    <rect
                      x={x}
                      y={y}
                      width={Math.max(2, w)}
                      height={Math.max(2, h)}
                      strokeLinejoin="round"
                      {...glowStrokes.inner}
                    />
                  </g>
                )}
                <rect
                  x={x}
                  y={y}
                  width={Math.max(2, w)}
                  height={Math.max(2, h)}
                  fill={hlFill}
                  opacity={hlOp}
                />
              </g>
            );
          }

          if (annot.type === 'rect') {
            const fillOp = (annot.style.fillOpacity ?? 1) * opacity;
            const hasVisibleStroke = borderOp > 0 && sw > 0 && stroke !== 'none';
            return (
              <g key={annot.id}>
                {glowStrokes && (
                  <g filter={glowFilterUrl}>
                    <rect
                      x={x}
                      y={y}
                      width={Math.max(2, w)}
                      height={Math.max(2, h)}
                      strokeLinejoin="round"
                      {...glowStrokes.outer}
                    />
                    <rect
                      x={x}
                      y={y}
                      width={Math.max(2, w)}
                      height={Math.max(2, h)}
                      strokeLinejoin="round"
                      {...glowStrokes.inner}
                    />
                  </g>
                )}
                <rect
                  x={x}
                  y={y}
                  width={Math.max(2, w)}
                  height={Math.max(2, h)}
                  stroke={hasVisibleStroke ? stroke : 'none'}
                  strokeWidth={sw}
                  strokeDasharray={dashArr}
                  strokeOpacity={borderOp}
                  fill={fill}
                  fillOpacity={fill !== 'none' ? fillOp : 0}
                />
              </g>
            );
          }

          if (annot.type === 'oval') {
            const fillOp = (annot.style.fillOpacity ?? 0.35) * opacity;
            const hasVisibleStroke = borderOp > 0 && sw > 0 && stroke !== 'none';
            return (
              <g key={annot.id}>
                {glowStrokes && (
                  <g filter={glowFilterUrl}>
                    <ellipse
                      cx={x + w / 2}
                      cy={y + h / 2}
                      rx={Math.max(1, w / 2)}
                      ry={Math.max(1, h / 2)}
                      {...glowStrokes.outer}
                    />
                    <ellipse
                      cx={x + w / 2}
                      cy={y + h / 2}
                      rx={Math.max(1, w / 2)}
                      ry={Math.max(1, h / 2)}
                      {...glowStrokes.inner}
                    />
                  </g>
                )}
                <ellipse
                  cx={x + w / 2}
                  cy={y + h / 2}
                  rx={Math.max(1, w / 2)}
                  ry={Math.max(1, h / 2)}
                  stroke={hasVisibleStroke ? stroke : 'none'}
                  strokeWidth={sw}
                  strokeDasharray={dashArr}
                  strokeOpacity={borderOp}
                  fill={fill}
                  fillOpacity={fill !== 'none' ? fillOp : 0}
                />
              </g>
            );
          }

          if (annot.type === 'cloud') {
            const fillOp = (annot.style.fillOpacity ?? 0.35) * opacity;
            const hasVisibleStroke = borderOp > 0 && sw > 0 && stroke !== 'none';
            const cloudD = buildCloudPath(x, y, w, h);
            return (
              <g key={annot.id}>
                {glowStrokes && (
                  <g filter={glowFilterUrl}>
                    <path d={cloudD} strokeLinejoin="round" {...glowStrokes.outer} />
                    <path d={cloudD} strokeLinejoin="round" {...glowStrokes.inner} />
                  </g>
                )}
                <path
                  d={cloudD}
                  stroke={hasVisibleStroke ? stroke : 'none'}
                  strokeWidth={sw}
                  strokeDasharray={dashArr}
                  strokeOpacity={borderOp}
                  fill={fill}
                  fillOpacity={fill !== 'none' ? fillOp : 0}
                />
              </g>
            );
          }

          if (annot.type === 'line' || annot.type === 'arrow' || annot.type === 'distance') {
            const x1 = annot.x * widthPx;
            const y1 = annot.y * heightPx;
            const x2 = (annot.x2 ?? annot.x + annot.width) * widthPx;
            const y2 = (annot.y2 ?? annot.y + annot.height) * heightPx;
            const startCap = getEffectiveAnnotStartCap(annot);
            const endCap = getEffectiveAnnotEndCap(annot);
            const startAlign = annot.style.lineStartCapAlign;
            const endAlign = annot.style.lineEndCapAlign;
            const strokeColor = stroke === 'none' ? '#2563EB' : stroke;
            const linearSwPt = annot.style.strokeWidth ?? 2;
            const clipped = computeClippedLineEndpoints(
              x1,
              y1,
              x2,
              y2,
              startCap,
              startAlign,
              endCap,
              endAlign,
              linearSwPt,
              scale
            );
            const angle = Math.atan2(y2 - y1, x2 - x1);

            let distanceBadgeLayout:
              | {
                  midX: number;
                  midY: number;
                  rotDeg: number;
                  boxW: number;
                  boxH: number;
                  labelFs: number;
                  label: string;
                }
              | null = null;
            if (annot.type === 'distance') {
              const mCfg = annot.measureSettings || measureSettings;
              const label = computeScaledDistanceLabel(
                annot.x * baseSize.width,
                annot.y * baseSize.height,
                (annot.x2 ?? annot.x + annot.width) * baseSize.width,
                (annot.y2 ?? annot.y + annot.height) * baseSize.height,
                annot.distanceScale || distanceScale,
                annot.distanceUnit,
                mCfg
              );
              const midX = (x1 + x2) / 2;
              const midY = (y1 + y2) / 2;
              const rotDeg = computeMeasureTextAngleDeg(
                x1,
                y1,
                x2,
                y2,
                mCfg.textRotationMode,
                annot.lockedTextAngleDeg
              );
              const labelFs = Math.max(8, (mCfg.fontSize || 12) * (mCfg.scaleWithZoom ? scale : 1));
              const boxW = Math.max(labelFs * 3, label.length * labelFs * 0.64 + 10);
              const boxH = labelFs * 1.45;
              distanceBadgeLayout = { midX, midY, rotDeg, boxW, boxH, labelFs, label };
            }

            return (
              <g key={annot.id}>
                {glow && glowStrokes && (
                  <g filter={glowFilterUrl}>
                    <line
                      x1={clipped.sx1}
                      y1={clipped.sy1}
                      x2={clipped.sx2}
                      y2={clipped.sy2}
                      strokeLinecap="round"
                      {...glowStrokes.outer}
                    />
                    <line
                      x1={clipped.sx1}
                      y1={clipped.sy1}
                      x2={clipped.sx2}
                      y2={clipped.sy2}
                      strokeLinecap="round"
                      {...glowStrokes.inner}
                    />
                    {renderSvgLineCap(
                      `${annot.id}-start-glow-outer`,
                      x1,
                      y1,
                      angle + Math.PI,
                      startCap,
                      startAlign,
                      strokeColor,
                      linearSwPt,
                      scale,
                      1,
                      { color: HOVER_GLOW_OUTER_COLOR, expandPx: glow.capOuterExpandPx }
                    )}
                    {renderSvgLineCap(
                      `${annot.id}-end-glow-outer`,
                      x2,
                      y2,
                      angle,
                      endCap,
                      endAlign,
                      strokeColor,
                      linearSwPt,
                      scale,
                      1,
                      { color: HOVER_GLOW_OUTER_COLOR, expandPx: glow.capOuterExpandPx }
                    )}
                    {renderSvgLineCap(
                      `${annot.id}-start-glow-inner`,
                      x1,
                      y1,
                      angle + Math.PI,
                      startCap,
                      startAlign,
                      strokeColor,
                      linearSwPt,
                      scale,
                      1,
                      { color: HOVER_GLOW_INNER_COLOR, expandPx: glow.capInnerExpandPx }
                    )}
                    {renderSvgLineCap(
                      `${annot.id}-end-glow-inner`,
                      x2,
                      y2,
                      angle,
                      endCap,
                      endAlign,
                      strokeColor,
                      linearSwPt,
                      scale,
                      1,
                      { color: HOVER_GLOW_INNER_COLOR, expandPx: glow.capInnerExpandPx }
                    )}
                    {distanceBadgeLayout && (
                      <g
                        transform={`translate(${distanceBadgeLayout.midX}, ${distanceBadgeLayout.midY}) rotate(${distanceBadgeLayout.rotDeg})`}
                      >
                        <rect
                          x={-distanceBadgeLayout.boxW / 2}
                          y={-distanceBadgeLayout.boxH / 2}
                          width={distanceBadgeLayout.boxW}
                          height={distanceBadgeLayout.boxH}
                          rx={2}
                          fill="none"
                          stroke={HOVER_GLOW_OUTER_COLOR}
                          strokeWidth={glow.badgeOuterStrokePx}
                        />
                        <rect
                          x={-distanceBadgeLayout.boxW / 2}
                          y={-distanceBadgeLayout.boxH / 2}
                          width={distanceBadgeLayout.boxW}
                          height={distanceBadgeLayout.boxH}
                          rx={2}
                          fill="none"
                          stroke={HOVER_GLOW_INNER_COLOR}
                          strokeWidth={glow.badgeInnerStrokePx}
                        />
                      </g>
                    )}
                  </g>
                )}
                <line
                  x1={clipped.sx1}
                  y1={clipped.sy1}
                  x2={clipped.sx2}
                  y2={clipped.sy2}
                  stroke={strokeColor}
                  strokeWidth={sw}
                  strokeDasharray={dashArr}
                  opacity={borderOp}
                />
                {renderSvgLineCap(
                  `${annot.id}-start`,
                  x1,
                  y1,
                  angle + Math.PI,
                  startCap,
                  startAlign,
                  strokeColor,
                  linearSwPt,
                  scale,
                  borderOp
                )}
                {renderSvgLineCap(
                  `${annot.id}-end`,
                  x2,
                  y2,
                  angle,
                  endCap,
                  endAlign,
                  strokeColor,
                  linearSwPt,
                  scale,
                  borderOp
                )}
                {distanceBadgeLayout && (
                  <g
                    transform={`translate(${distanceBadgeLayout.midX}, ${distanceBadgeLayout.midY}) rotate(${distanceBadgeLayout.rotDeg})`}
                  >
                    <rect
                      x={-distanceBadgeLayout.boxW / 2}
                      y={-distanceBadgeLayout.boxH / 2}
                      width={distanceBadgeLayout.boxW}
                      height={distanceBadgeLayout.boxH}
                      rx={2}
                      fill="#FFFFFF"
                      stroke={strokeColor}
                      strokeWidth={1}
                    />
                    <text
                      x={0}
                      y={distanceBadgeLayout.labelFs * 0.34}
                      textAnchor="middle"
                      fontSize={distanceBadgeLayout.labelFs}
                      fontFamily="JetBrains Mono, monospace"
                      fontWeight="bold"
                      fill={strokeColor}
                    >
                      {distanceBadgeLayout.label}
                    </text>
                  </g>
                )}
              </g>
            );
          }

          if (annot.type === 'callout' && annot.pointerX !== undefined && annot.pointerY !== undefined) {
            const px = annot.pointerX * widthPx;
            const py = annot.pointerY * heightPx;
            const boxMidX = x + w / 2;
            const boxMidY = y + h / 2;
            const anchorX = px < boxMidX ? x : x + w;
            const anchorY = boxMidY;
            const kneeX = anchorX + (px < boxMidX ? -14 * scale : 14 * scale);
            const leaderColor = stroke === 'none' ? '#DC2626' : stroke;
            const calloutSwPt = annot.style.strokeWidth ?? 1.5;
            const angle = Math.atan2(py - anchorY, px - kneeX);
            return (
              <g key={annot.id}>
                {glow && glowStrokes && (
                  <g filter={glowFilterUrl}>
                    <polyline
                      points={`${anchorX},${anchorY} ${kneeX},${anchorY} ${px},${py}`}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      {...glowStrokes.outer}
                    />
                    <polyline
                      points={`${anchorX},${anchorY} ${kneeX},${anchorY} ${px},${py}`}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      {...glowStrokes.inner}
                    />
                    {renderSvgLineCap(
                      `${annot.id}-callout-tip-glow-outer`,
                      px,
                      py,
                      angle,
                      'closed-arrow',
                      'edge',
                      leaderColor,
                      calloutSwPt,
                      scale,
                      1,
                      { color: HOVER_GLOW_OUTER_COLOR, expandPx: glow.capOuterExpandPx }
                    )}
                    {renderSvgLineCap(
                      `${annot.id}-callout-tip-glow-inner`,
                      px,
                      py,
                      angle,
                      'closed-arrow',
                      'edge',
                      leaderColor,
                      calloutSwPt,
                      scale,
                      1,
                      { color: HOVER_GLOW_INNER_COLOR, expandPx: glow.capInnerExpandPx }
                    )}
                  </g>
                )}
                <polyline
                  points={`${anchorX},${anchorY} ${kneeX},${anchorY} ${px},${py}`}
                  fill="none"
                  stroke={leaderColor}
                  strokeWidth={sw}
                  opacity={borderOp}
                />
                {renderSvgLineCap(
                  `${annot.id}-callout-tip`,
                  px,
                  py,
                  angle,
                  'closed-arrow',
                  'edge',
                  leaderColor,
                  calloutSwPt,
                  scale,
                  borderOp
                )}
              </g>
            );
          }

          if (annot.type === 'checkmark') {
            const cw = Math.max(12 * scale, w);
            const ch = Math.max(12 * scale, h);
            const strokeColor = stroke === 'none' ? '#16A34A' : stroke;
            const effChkSw = Math.max(1.8 * scale, sw);
            const pts = `${x + cw * 0.15},${y + ch * 0.55} ${x + cw * 0.42},${y + ch * 0.82} ${x + cw * 0.88},${y + ch * 0.2}`;
            return (
              <g key={annot.id}>
                {glowStrokes && (
                  <g filter={glowFilterUrl}>
                    <polyline
                      points={pts}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      {...glowStrokes.outer}
                    />
                    <polyline
                      points={pts}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      {...glowStrokes.inner}
                    />
                  </g>
                )}
                <polyline
                  points={pts}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth={effChkSw}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={borderOp}
                />
              </g>
            );
          }

          if (annot.type === 'ink' && annot.inkPaths) {
            const strokeColor = stroke === 'none' ? '#2563EB' : stroke;
            return (
              <g key={annot.id}>
                {glowStrokes && (
                  <g filter={glowFilterUrl}>
                    {annot.inkPaths.map((path, idx) => (
                      <React.Fragment key={`ink-glow-${idx}`}>
                        <polyline
                          points={path.map((p) => `${p.x * widthPx},${p.y * heightPx}`).join(' ')}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          {...glowStrokes.outer}
                        />
                        <polyline
                          points={path.map((p) => `${p.x * widthPx},${p.y * heightPx}`).join(' ')}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          {...glowStrokes.inner}
                        />
                      </React.Fragment>
                    ))}
                  </g>
                )}
                {annot.inkPaths.map((path, idx) => (
                  <polyline
                    key={idx}
                    points={path.map((p) => `${p.x * widthPx},${p.y * heightPx}`).join(' ')}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth={sw}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity={borderOp}
                  />
                ))}
              </g>
            );
          }

          return null;
        })}
      </svg>

      {/* 5. Active Drawing Draft, Live Snap Guides & Debug Highlight SVG Layer (above placed annotations & ghost previews) */}
      <svg
        width={widthPx}
        height={heightPx}
        viewBox={`0 0 ${widthPx} ${heightPx}`}
        className="absolute inset-0 pointer-events-none overflow-visible"
        style={{ zIndex: BASE_TIER_Z.CANVAS.SNAP_AND_DRAFT }}
      >
        {/* Active Drawing Draft */}
        {drawDraft?.kind === 'box' &&
          (() => {
            const dx = drawDraft.xPt * scale;
            const dy = drawDraft.yPt * scale;
            const dw = Math.max(2, drawDraft.wPt * scale);
            const dh = Math.max(2, drawDraft.hPt * scale);
            const opacity = activeStyle.opacity ?? 1;
            const borderOp = (activeStyle.borderOpacity ?? 1) * opacity;
            const stroke =
              activeStyle.strokeColor && activeStyle.strokeColor !== 'transparent'
                ? activeStyle.strokeColor
                : 'none';
            const fill =
              activeStyle.fillColor && activeStyle.fillColor !== 'transparent'
                ? activeStyle.fillColor
                : 'none';
            const sw = (activeStyle.strokeWidth ?? 2) * scale;
            const dashArr = getStrokeDashArray(activeStyle.lineStyle, sw);

            if (drawDraft.tool === 'area-highlight') {
              const hlFill = fill === 'none' ? '#FFED00' : fill;
              const hlOp = Math.min(0.45, (activeStyle.fillOpacity ?? 0.85) * opacity);
              return (
                <rect
                  x={dx}
                  y={dy}
                  width={dw}
                  height={dh}
                  fill={hlFill}
                  opacity={hlOp}
                />
              );
            }

            if (drawDraft.tool === 'rect') {
              const fillOp = (activeStyle.fillOpacity ?? 1) * opacity;
              const hasVisibleStroke = borderOp > 0 && sw > 0 && stroke !== 'none';
              const hasVisibleFill = fill !== 'none' && fillOp > 0;
              return (
                <rect
                  x={dx}
                  y={dy}
                  width={dw}
                  height={dh}
                  stroke={
                    hasVisibleStroke
                      ? stroke
                      : !hasVisibleFill
                      ? 'rgba(37, 99, 235, 0.45)'
                      : 'none'
                  }
                  strokeWidth={hasVisibleStroke ? sw : !hasVisibleFill ? 1 : 0}
                  strokeDasharray={hasVisibleStroke ? dashArr : !hasVisibleFill ? '4 3' : undefined}
                  strokeOpacity={hasVisibleStroke ? borderOp : 1}
                  fill={fill}
                  fillOpacity={fill !== 'none' ? fillOp : 0}
                />
              );
            }

            if (drawDraft.tool === 'oval') {
              const fillOp = (activeStyle.fillOpacity ?? 0.35) * opacity;
              const hasVisibleStroke = borderOp > 0 && sw > 0 && stroke !== 'none';
              const hasVisibleFill = fill !== 'none' && fillOp > 0;
              return (
                <ellipse
                  cx={dx + dw / 2}
                  cy={dy + dh / 2}
                  rx={Math.max(1, dw / 2)}
                  ry={Math.max(1, dh / 2)}
                  stroke={
                    hasVisibleStroke
                      ? stroke
                      : !hasVisibleFill
                      ? 'rgba(37, 99, 235, 0.45)'
                      : 'none'
                  }
                  strokeWidth={hasVisibleStroke ? sw : !hasVisibleFill ? 1 : 0}
                  strokeDasharray={hasVisibleStroke ? dashArr : !hasVisibleFill ? '4 3' : undefined}
                  strokeOpacity={hasVisibleStroke ? borderOp : 1}
                  fill={fill}
                  fillOpacity={fill !== 'none' ? fillOp : 0}
                />
              );
            }

            if (drawDraft.tool === 'textbox' || drawDraft.tool === 'callout') {
              const boxSw = Math.max(1, (activeStyle.strokeWidth ?? 1.5) * scale);
              const hasBoxBorder =
                stroke !== 'none' && borderOp > 0 && (activeStyle.strokeWidth ?? 0) > 0;
              const boxFillOp =
                (activeStyle.fillOpacity ?? (drawDraft.tool === 'callout' ? 0.95 : 1)) * opacity;
              const hasBoxFill = fill !== 'none' && boxFillOp > 0;
              const boxDashArr = getStrokeDashArray(activeStyle.lineStyle, boxSw);
              const inset = hasBoxBorder ? Math.min(boxSw / 2, Math.min(dw, dh) / 4) : 0;

              const boxRect = (
                <rect
                  x={dx + inset}
                  y={dy + inset}
                  width={Math.max(1, dw - inset * 2)}
                  height={Math.max(1, dh - inset * 2)}
                  stroke={
                    hasBoxBorder
                      ? stroke
                      : !hasBoxFill
                      ? 'rgba(37, 99, 235, 0.45)'
                      : 'none'
                  }
                  strokeWidth={hasBoxBorder ? boxSw : !hasBoxFill ? 1 : 0}
                  strokeDasharray={hasBoxBorder ? boxDashArr : !hasBoxFill ? '4 3' : undefined}
                  strokeOpacity={hasBoxBorder ? borderOp : 1}
                  fill={hasBoxFill ? fill : 'none'}
                  fillOpacity={hasBoxFill ? boxFillOp : 0}
                />
              );

              if (drawDraft.tool === 'callout') {
                const px =
                  Math.max(0, drawDraft.xPt / Math.max(1, baseSize.width) - 0.06) * widthPx;
                const py =
                  Math.min(
                    1,
                    (drawDraft.yPt + drawDraft.hPt * 0.5) / Math.max(1, baseSize.height)
                  ) * heightPx;
                const boxMidX = dx + dw / 2;
                const boxMidY = dy + dh / 2;
                const anchorX = px < boxMidX ? dx : dx + dw;
                const anchorY = boxMidY;
                const kneeX = anchorX + (px < boxMidX ? -14 * scale : 14 * scale);
                const leaderColor = stroke === 'none' ? '#DC2626' : stroke;
                const angle = Math.atan2(py - anchorY, px - kneeX);
                return (
                  <g>
                    <polyline
                      points={`${anchorX},${anchorY} ${kneeX},${anchorY} ${px},${py}`}
                      fill="none"
                      stroke={leaderColor}
                      strokeWidth={sw}
                      opacity={borderOp}
                    />
                    {renderSvgLineCap(
                      'draw-draft-callout-tip',
                      px,
                      py,
                      angle,
                      'closed-arrow',
                      'edge',
                      leaderColor,
                      activeStyle.strokeWidth ?? 1.5,
                      scale,
                      borderOp
                    )}
                    {boxRect}
                  </g>
                );
              }

              return boxRect;
            }

            return (
              <rect
                x={dx}
                y={dy}
                width={Math.max(1, drawDraft.wPt * scale)}
                height={Math.max(1, drawDraft.hPt * scale)}
                fill={
                  drawDraft.tool === 'snapshot'
                    ? 'rgba(37, 99, 235, 0.12)'
                    : 'rgba(37, 99, 235, 0.08)'
                }
                stroke="#2563EB"
                strokeWidth={1.5}
                strokeDasharray={drawDraft.tool === 'snapshot' ? '4 3' : undefined}
              />
            );
          })()}

        {drawDraft?.kind === 'line' && (
          <g>
            <line
              x1={drawDraft.x1Pt * scale}
              y1={drawDraft.y1Pt * scale}
              x2={drawDraft.x2Pt * scale}
              y2={drawDraft.y2Pt * scale}
              stroke={
                activeStyle.strokeColor && activeStyle.strokeColor !== 'transparent'
                  ? activeStyle.strokeColor
                  : '#2563EB'
              }
              strokeWidth={Math.max(1.5, (activeStyle.strokeWidth ?? 2) * scale)}
            />
            {drawDraft.tool === 'distance' && (
              <text
                x={((drawDraft.x1Pt + drawDraft.x2Pt) / 2) * scale}
                y={((drawDraft.y1Pt + drawDraft.y2Pt) / 2) * scale - 8}
                textAnchor="middle"
                fontSize={11}
                fontFamily="JetBrains Mono, monospace"
                fontWeight="bold"
                fill="#2563EB"
              >
                {computeScaledDistanceLabel(
                  drawDraft.x1Pt,
                  drawDraft.y1Pt,
                  drawDraft.x2Pt,
                  drawDraft.y2Pt,
                  distanceScale,
                  undefined,
                  measureSettings
                )}
              </text>
            )}
          </g>
        )}

        {drawDraft?.kind === 'marquee' && (
          <rect
            x={Math.min(drawDraft.startXPt, drawDraft.curXPt) * scale}
            y={Math.min(drawDraft.startYPt, drawDraft.curYPt) * scale}
            width={Math.abs(drawDraft.curXPt - drawDraft.startXPt) * scale}
            height={Math.abs(drawDraft.curYPt - drawDraft.startYPt) * scale}
            fill="rgba(37, 99, 235, 0.1)"
            stroke="#2563EB"
            strokeWidth={1}
            strokeDasharray="4 3"
          />
        )}

        {/* Snap Guide Lines */}
        {[
          ...snapGuides,
          ...(typewriterPreview?.guides || []),
          ...(stampPreview?.guides || []),
        ].map((g, idx) => {
          const x1 = g.x1Pt * scale;
          const y1 = g.y1Pt * scale;
          const x2 = g.x2Pt * scale;
          const y2 = g.y2Pt * scale;
          if (g.kind === 'point') {
            const isBelow = g.labelPlacement === 'below';
            const anchorY = (g.labelYPt ?? g.y1Pt) * scale;
            const textAnchor = g.labelAlign ?? 'start';
            const labelX = isBelow ? x1 : x1 + 6;
            const labelY = isBelow ? Math.max(y1 + 5, anchorY + 4) : y1 - 6;
            return (
              <g key={`guide-${idx}`}>
                <circle cx={x1} cy={y1} r={3.5} fill="#2563EB" stroke="#FFFFFF" strokeWidth={1} />
                {g.label && (
                  <text
                    x={labelX}
                    y={labelY}
                    textAnchor={textAnchor}
                    dominantBaseline={isBelow ? 'hanging' : 'auto'}
                    fontSize={10}
                    fontFamily="sans-serif"
                    fontWeight="bold"
                    fill="#1D4ED8"
                    stroke="rgba(255, 255, 255, 0.94)"
                    strokeWidth={3}
                    strokeLinejoin="round"
                    style={{ paintOrder: 'stroke' }}
                  >
                    {g.label}
                  </text>
                )}
              </g>
            );
          }
          const color =
            g.kind === 'target-line'
              ? '#0EA5E9'
              : g.kind === 'angle'
              ? '#7C3AED'
              : '#2563EB';
          return (
            <g key={`guide-${idx}`}>
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={color}
                strokeWidth={g.kind === 'target-line' ? 2 : 1}
                strokeDasharray={g.kind === 'target-line' ? undefined : '4 3'}
                opacity={0.85}
              />
              {g.label && (
                <text
                  x={(x1 + x2) / 2 + 6}
                  y={(y1 + y2) / 2 - 6}
                  fontSize={10}
                  fontFamily="JetBrains Mono, monospace"
                  fontWeight="bold"
                  fill={color}
                >
                  {g.label}
                </text>
              )}
            </g>
          );
        })}

        {/* Visual Debug Overlay: Detected Raster Lines */}
        {showRasterLineDebugOverlay &&
          detectedRasterLines?.map((rl, rIdx) => {
            const x1 = (rl.orientation === 'h' ? rl.startPt : rl.posPt) * scale;
            const y1 = (rl.orientation === 'h' ? rl.posPt : rl.startPt) * scale;
            const x2 = (rl.orientation === 'h' ? rl.endPt : rl.posPt) * scale;
            const y2 = (rl.orientation === 'h' ? rl.posPt : rl.endPt) * scale;
            return (
              <line
                key={`raster-dbg-${rIdx}`}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke="#10B981"
                strokeWidth={Math.max(1.5, (rl.thicknessPt || 1) * scale)}
                opacity={0.75}
              />
            );
          })}

        {/* Active Debug Highlight Box */}
        {activeDebugHighlight && activeDebugHighlight.pageNumber === pageNumber && (
          <rect
            x={activeDebugHighlight.xMinPt * scale}
            y={activeDebugHighlight.yMinPt * scale}
            width={Math.max(2, (activeDebugHighlight.xMaxPt - activeDebugHighlight.xMinPt) * scale)}
            height={Math.max(2, (activeDebugHighlight.yMaxPt - activeDebugHighlight.yMinPt) * scale)}
            fill="rgba(234, 88, 12, 0.16)"
            stroke="#EA580C"
            strokeWidth={2}
          />
        )}
      </svg>

      {/* 6. Live Ghost Previews (Typewriter & Signature / Stamp) */}
      {typewriterPreview && (() => {
        const twToRgba = (hex: string | undefined, a: number): string | undefined => {
          if (!hex || hex === 'transparent') return undefined;
          const clean = hex.replace('#', '');
          const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
          const num = parseInt(full, 16);
          if (Number.isNaN(num)) return hex;
          return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${Math.max(0, Math.min(1, a))})`;
        };
        const baseOpacity = activeStyle.opacity ?? 1;
        const borderOp = (activeStyle.borderOpacity ?? 1) * baseOpacity;
        const fillOp = (activeStyle.fillOpacity ?? 0) * baseOpacity;
        const hasBorder =
          Boolean(activeStyle.strokeColor && activeStyle.strokeColor !== 'transparent') &&
          borderOp > 0 &&
          (activeStyle.strokeWidth ?? 0) > 0;
        const hasFill =
          Boolean(activeStyle.fillColor && activeStyle.fillColor !== 'transparent') &&
          fillOp > 0;

        const baseFontPx = (activeStyle.fontSize || 12) * scale;
        const isSup = activeStyle.textScript === 'superscript';
        const isSub = activeStyle.textScript === 'subscript';
        const effFontPx = isSup || isSub ? Math.max(2, baseFontPx * 0.72) : baseFontPx;
        const decors: string[] = [];
        if (activeStyle.underline) decors.push('underline');
        if (activeStyle.strikethrough) decors.push('line-through');
        const lh = activeStyle.lineHeight ?? 1;
        const indentPx = (activeStyle.textIndentLevel ?? 0) * 14 * scale;
        const spaceBeforePx = (activeStyle.spaceBefore ?? 0) * scale;
        const spaceAfterPx = (activeStyle.spaceAfter ?? 0) * scale;
        const horizPadPx = 2 * scale;
        const hasCharScale = Boolean(activeStyle.charScaleX && activeStyle.charScaleX !== 100);
        const textLines = (typewriterPreview.placeholderText || '').split('\n');

        return (
          <div
            className="absolute pointer-events-none whitespace-pre box-border"
            style={{
              zIndex: BASE_TIER_Z.CANVAS.GHOST_PREVIEW,
              left: `${typewriterPreview.boxLeftPt * scale}px`,
              top: `${typewriterPreview.boxTopPt * scale}px`,
              width: `${typewriterPreview.boxWidthPt * scale}px`,
              border: hasBorder
                ? `${Math.max(1, (activeStyle.strokeWidth ?? 1.5) * scale)}px ${
                    activeStyle.lineStyle === 'dashed'
                      ? 'dashed'
                      : activeStyle.lineStyle === 'dotted'
                      ? 'dotted'
                      : 'solid'
                  } ${twToRgba(activeStyle.strokeColor, borderOp) || activeStyle.strokeColor}`
                : '1px dashed rgba(37, 99, 235, 0.75)',
              backgroundColor: hasFill
                ? twToRgba(activeStyle.fillColor, fillOp)
                : 'rgba(239, 246, 255, 0.35)',
              paddingLeft: `${horizPadPx + indentPx}px`,
              paddingRight: `${horizPadPx}px`,
              paddingTop: 0,
              paddingBottom: 0,
              fontFamily: resolveCanvasFontFamily(activeStyle.fontFamily),
              fontSize: `${effFontPx}px`,
              fontWeight: activeStyle.fontWeight || 'normal',
              fontStyle: activeStyle.fontStyle || 'normal',
              lineHeight: lh,
              textAlign: typewriterPreview.textAlign,
              tabSize: 4,
            }}
          >
            {textLines.map((lineText, lIdx) => (
              <div
                key={lIdx}
                style={{
                  boxSizing: 'content-box',
                  minHeight: `${effFontPx * lh}px`,
                  paddingTop: spaceBeforePx > 0 ? `${spaceBeforePx}px` : undefined,
                  paddingBottom: spaceAfterPx > 0 ? `${spaceAfterPx}px` : undefined,
                }}
              >
                <span
                  style={{
                    fontFamily: resolveCanvasFontFamily(activeStyle.fontFamily),
                    fontSize: `${effFontPx}px`,
                    fontWeight: activeStyle.fontWeight || 'normal',
                    fontStyle: activeStyle.fontStyle || 'normal',
                    textDecoration: decors.length > 0 ? decors.join(' ') : undefined,
                    color: activeStyle.textColor || '#0F172A',
                    opacity: (activeStyle.textOpacity ?? 1) * baseOpacity,
                    backgroundColor:
                      activeStyle.textHighlightColor &&
                      activeStyle.textHighlightColor !== 'transparent'
                        ? activeStyle.textHighlightColor
                        : undefined,
                    letterSpacing: activeStyle.letterSpacing
                      ? `${activeStyle.letterSpacing * scale}px`
                      : undefined,
                    wordSpacing: activeStyle.wordSpacing
                      ? `${activeStyle.wordSpacing * scale}px`
                      : undefined,
                    verticalAlign: isSup ? 'super' : isSub ? 'sub' : undefined,
                    display: hasCharScale ? 'inline-block' : undefined,
                    transform: hasCharScale
                      ? `scaleX(${(activeStyle.charScaleX ?? 100) / 100})`
                      : undefined,
                    transformOrigin: 'left center',
                  }}
                >
                  {lineText.length === 0 ? '\u200B' : lineText}
                </span>
              </div>
            ))}
          </div>
        );
      })()}

      {stampPreview &&
        activeStamp &&
        (() => {
          const previewSymbol = activeStamp.symbolId
            ? getStampSymbolById(activeStamp.symbolId)
            : undefined;
          const isTextStampGhost = !activeStamp.imageDataUrl && !previewSymbol;
          if (isTextStampGhost) {
            const bCol = activeStamp.borderColor || activeStamp.color || activeStyle.strokeColor;
            const bOp = activeStamp.borderOpacity ?? activeStyle.borderOpacity ?? 1;
            const bw = activeStamp.borderWidth ?? activeStyle.strokeWidth ?? 2;
            const hasVisBorder = Boolean(bCol && bCol !== 'transparent' && bOp > 0 && bw > 0);
            const fCol = activeStamp.fillColor || 'transparent';
            const fOp = activeStamp.fillOpacity ?? activeStyle.fillOpacity ?? 1;
            const hasVisFill = Boolean(fCol && fCol !== 'transparent' && fOp > 0);
            const tCol = activeStamp.textColor || activeStamp.color || activeStyle.textColor || '#DC2626';
            const tOp = activeStamp.textOpacity ?? activeStyle.textOpacity ?? 1;
            const masterOp = activeStyle.opacity ?? 1;
            return (
              <div
                className="absolute pointer-events-none flex items-center justify-center overflow-hidden"
                style={{
                  zIndex: BASE_TIER_Z.CANVAS.GHOST_PREVIEW,
                  left: `${stampPreview.boxLeftPt * scale}px`,
                  top: `${stampPreview.boxTopPt * scale}px`,
                  width: `${stampPreview.boxWidthPt * scale}px`,
                  height: `${stampPreview.boxHeightPt * scale}px`,
                  opacity: 0.78,
                }}
              >
                <div
                  className="w-full h-full flex items-center justify-center font-bold uppercase tracking-wider px-1 text-center"
                  style={{
                    boxSizing: 'border-box',
                    border: hasVisBorder
                      ? `${Math.max(1, bw * scale)}px solid ${stampColorToRgba(
                          bCol,
                          bOp * masterOp,
                          '#DC2626'
                        )}`
                      : '1px dashed rgba(37, 99, 235, 0.55)',
                    backgroundColor: hasVisFill
                      ? stampColorToRgba(fCol, fOp * masterOp, 'transparent')
                      : undefined,
                    color: stampColorToRgba(tCol, tOp * masterOp, '#DC2626'),
                    fontSize: `${(activeStyle.fontSize || 12) * scale}px`,
                  }}
                >
                  {activeStamp.text || activeStamp.label}
                </div>
              </div>
            );
          }

          return (
            <div
              className="absolute pointer-events-none border border-dashed border-blue-500 bg-blue-50/25 flex items-center justify-center"
              style={{
                zIndex: BASE_TIER_Z.CANVAS.GHOST_PREVIEW,
                left: `${stampPreview.boxLeftPt * scale}px`,
                top: `${stampPreview.boxTopPt * scale}px`,
                width: `${stampPreview.boxWidthPt * scale}px`,
                height: `${stampPreview.boxHeightPt * scale}px`,
              }}
            >
              {activeStamp.imageDataUrl ? (
                <img
                  src={activeStamp.imageDataUrl}
                  alt={activeStamp.label}
                  className="w-full h-full object-contain opacity-65"
                />
              ) : previewSymbol ? (
                <StampSymbolSvg
                  symbol={previewSymbol}
                  color={activeStamp.color || activeStyle.textColor}
                  opacity={0.65}
                />
              ) : null}
            </div>
          );
        })()}

      {/* 7. Interactive HTML Overlay Layer for Annotations & Selection Handles */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{ zIndex: BASE_TIER_Z.CANVAS.HTML_ANNOTATIONS }}
      >
        {/* Selected Line / Arrow / Distance Solid Blue Selection Indicator Layer (on top of placed lines, below handles) */}
        <svg
          width={widthPx}
          height={heightPx}
          viewBox={`0 0 ${widthPx} ${heightPx}`}
          className="absolute inset-0 pointer-events-none overflow-visible"
          style={{ zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_SELECTION_LINE }}
        >
          {pageAnnotations.map((annot) => {
            if (
              !selectedSet.has(annot.id) ||
              (annot.type !== 'line' && annot.type !== 'arrow' && annot.type !== 'distance')
            ) {
              return null;
            }
            const x1 = annot.x * widthPx;
            const y1 = annot.y * heightPx;
            const x2 = (annot.x2 ?? annot.x + annot.width) * widthPx;
            const y2 = (annot.y2 ?? annot.y + annot.height) * heightPx;
            return (
              <g key={`${annot.id}-sel-line`}>
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke="rgba(255, 255, 255, 0.6)"
                  strokeWidth={2.75}
                  strokeLinecap="round"
                />
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke="#2563EB"
                  strokeWidth={1.5}
                  strokeLinecap="round"
                />
              </g>
            );
          })}
        </svg>

        {pageAnnotations.map((annot) => {
          const isSelected = selectedSet.has(annot.id);
          const isEditing = editingAnnotId === annot.id;
          const bypassHit = shouldBypassAnnotationHit(annot) && !isEditing;
          const isHoveredBody = !bypassHit && hoveredAnnotId === annot.id;
          const isHighlightedSelection = isSelected;
          const isLineLike =
            annot.type === 'line' || annot.type === 'arrow' || annot.type === 'distance';
          const isSvgGlowHandled =
            isLineLike ||
            annot.type === 'rect' ||
            annot.type === 'oval' ||
            annot.type === 'cloud' ||
            annot.type === 'highlight' ||
            annot.type === 'area-highlight' ||
            annot.type === 'checkmark' ||
            annot.type === 'ink';
          const hideWrapperOutline = isLineLike || isEditing;

          const hasBorder =
            Boolean(annot.style.strokeColor && annot.style.strokeColor !== 'transparent') &&
            (annot.style.borderOpacity ?? 1) > 0 &&
            (annot.style.strokeWidth ?? 0) > 0;
          const hasFill =
            Boolean(annot.style.fillColor && annot.style.fillColor !== 'transparent') &&
            (annot.style.fillOpacity ?? 1) > 0;

          const htmlHoverGlow =
            isHoveredBody && !isSvgGlowHandled
              ? getAnnotationHoverGlowMetrics(annot, scale, 'html').cssBoxShadow
              : undefined;
          const boxSelShadow = isHighlightedSelection
            ? '0 0 0 3px rgba(37, 99, 235, 0.14)'
            : undefined;
          const boxShadowStyle = htmlHoverGlow ?? boxSelShadow;

          const boxOutlineStyle = hideWrapperOutline
            ? undefined
            : isHighlightedSelection
            ? '1.5px dashed #2563EB'
            : undefined;
          const boxOutlineOffset =
            !hideWrapperOutline && isHighlightedSelection ? '2px' : undefined;

          const isTextBox =
            annot.type === 'typewriter' || annot.type === 'textbox' || annot.type === 'callout';

          const x = annot.x * widthPx;
          const y = annot.y * heightPx;
          const w = Math.max(12, annot.width * widthPx);
          const h = Math.max(12, annot.height * heightPx);

          if (isLineLike) {
            const x1 = annot.x * widthPx;
            const y1 = annot.y * heightPx;
            const x2 = (annot.x2 ?? annot.x + annot.width) * widthPx;
            const y2 = (annot.y2 ?? annot.y + annot.height) * heightPx;
            const len = Math.max(8, Math.hypot(x2 - x1, y2 - y1));
            const angleDeg = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
            const lineEffSwPx = Math.max(0, (annot.style.strokeWidth ?? 2) * scale);
            const hitHalfH = Math.max(8, lineEffSwPx / 2 + 5);

            let distanceHitBadge: React.ReactNode = null;
            if (annot.type === 'distance') {
              const mCfg = annot.measureSettings || measureSettings;
              const label = computeScaledDistanceLabel(
                annot.x * baseSize.width,
                annot.y * baseSize.height,
                (annot.x2 ?? annot.x + annot.width) * baseSize.width,
                (annot.y2 ?? annot.y + annot.height) * baseSize.height,
                annot.distanceScale || distanceScale,
                annot.distanceUnit,
                mCfg
              );
              const midX = (x1 + x2) / 2;
              const midY = (y1 + y2) / 2;
              const rotDeg = computeMeasureTextAngleDeg(
                x1,
                y1,
                x2,
                y2,
                mCfg.textRotationMode,
                annot.lockedTextAngleDeg
              );
              const labelFs = Math.max(8, (mCfg.fontSize || 12) * (mCfg.scaleWithZoom ? scale : 1));
              const boxW = Math.max(labelFs * 3, label.length * labelFs * 0.64 + 10);
              const boxH = labelFs * 1.45;
              distanceHitBadge = (
                <div
                  className={`absolute ${bypassHit ? 'pointer-events-none' : 'pointer-events-auto cursor-move'}`}
                  style={{
                    left: `${midX - boxW / 2}px`,
                    top: `${midY - boxH / 2}px`,
                    width: `${boxW}px`,
                    height: `${boxH}px`,
                    transform: `rotate(${rotDeg}deg)`,
                  }}
                  onPointerEnter={() => {
                    if (!bypassHit) setHoveredAnnotId(annot.id);
                  }}
                  onPointerLeave={() =>
                    setHoveredAnnotId((prev) => (prev === annot.id ? null : prev))
                  }
                  onPointerDown={(e) => startMoveAnnotation(e, annot)}
                  onContextMenu={(e) => {
                    if (bypassHit) return;
                    e.preventDefault();
                    e.stopPropagation();
                    onSelectAnnotations([annot.id]);
                    onAnnotationContextMenu(e, annot);
                  }}
                />
              );
            }

            return (
              <React.Fragment key={annot.id}>
                <div
                  className={`absolute ${bypassHit ? 'pointer-events-none' : 'pointer-events-auto cursor-move'}`}
                  style={{
                    left: `${x1}px`,
                    top: `${y1 - hitHalfH}px`,
                    width: `${len}px`,
                    height: `${hitHalfH * 2}px`,
                    transformOrigin: `0 ${hitHalfH}px`,
                    transform: `rotate(${angleDeg}deg)`,
                  }}
                  onPointerEnter={() => {
                    if (!bypassHit) setHoveredAnnotId(annot.id);
                  }}
                  onPointerLeave={() =>
                    setHoveredAnnotId((prev) => (prev === annot.id ? null : prev))
                  }
                  onPointerDown={(e) => startMoveAnnotation(e, annot)}
                  onContextMenu={(e) => {
                    if (bypassHit) return;
                    e.preventDefault();
                    e.stopPropagation();
                    onSelectAnnotations([annot.id]);
                    onAnnotationContextMenu(e, annot);
                  }}
                />
                {distanceHitBadge}
                {isSelected && !bypassHit && (
                  <>
                    <div
                      onPointerDown={(e) => startResizeHandle(e, annot, 'p1')}
                      className="absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full bg-white border-2 border-blue-600 shadow pointer-events-auto cursor-grab"
                      style={{
                        left: `${x1}px`,
                        top: `${y1}px`,
                        zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE,
                      }}
                    />
                    <div
                      onPointerDown={(e) => startResizeHandle(e, annot, 'p2')}
                      className="absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full bg-white border-2 border-blue-600 shadow pointer-events-auto cursor-grab"
                      style={{
                        left: `${x2}px`,
                        top: `${y2}px`,
                        zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE,
                      }}
                    />
                  </>
                )}
              </React.Fragment>
            );
          }

          const symbolDef = annot.stampSymbolId ? getStampSymbolById(annot.stampSymbolId) : undefined;
          const toRgba = (hex: string | undefined, a: number): string | undefined => {
            if (!hex || hex === 'transparent') return undefined;
            const clean = hex.replace('#', '');
            const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
            const num = parseInt(full, 16);
            if (Number.isNaN(num)) return hex;
            return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${Math.max(0, Math.min(1, a))})`;
          };
          const borderOp = (annot.style.borderOpacity ?? 1) * (annot.style.opacity ?? 1);
          const fillOp =
            (annot.style.fillOpacity ??
              (annot.type === 'callout' ? 0.95 : annot.type === 'textbox' ? 1 : 0)) *
            (annot.style.opacity ?? 1);
          const formFontSizePt =
            annot.type === 'form-textfield'
              ? computeFormFieldFontSizePt({
                  text: annot.text || '',
                  boxWidthPt: annot.width * baseSize.width,
                  boxHeightPt: annot.height * baseSize.height,
                  maxFontSizePt: annot.style.fontSize || 12,
                  shrinkToFit: Boolean(annot.formField?.shrinkToFit),
                  multiline: Boolean(annot.formField?.multiline),
                  lineHeight: annot.style.lineHeight ?? 1,
                })
              : annot.style.fontSize || 12;

          const twLocal =
            annot.type === 'typewriter'
              ? resolveTypewriterLocalSizePt(annot, baseSize.width, baseSize.height)
              : null;
          const typewriterFitScale =
            annot.type === 'typewriter' && twLocal
              ? computeTypewriterFitScale(annot, twLocal.localWidthPt, twLocal.localHeightPt)
              : 1;
          const useAutoLegacyTypewriterHeight =
            annot.type === 'typewriter' && !annot.typewriterShrinkToFit && !isEditing;

          const calloutLeaderHits =
            annot.type === 'callout' &&
            annot.pointerX !== undefined &&
            annot.pointerY !== undefined
              ? (() => {
                  const px = annot.pointerX * widthPx;
                  const py = annot.pointerY * heightPx;
                  const boxMidX = x + w / 2;
                  const boxMidY = y + h / 2;
                  const anchorX = px < boxMidX ? x : x + w;
                  const anchorY = boxMidY;
                  const kneeX = anchorX + (px < boxMidX ? -14 * scale : 14 * scale);
                  const segs = [
                    { x1: anchorX, y1: anchorY, x2: kneeX, y2: anchorY },
                    { x1: kneeX, y1: anchorY, x2: px, y2: py },
                  ];
                  const hitHalf = Math.max(7, ((annot.style.strokeWidth ?? 1.5) * scale) / 2 + 4);
                  return segs.map((seg, sIdx) => {
                    const segLen = Math.max(6, Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1));
                    const segDeg = (Math.atan2(seg.y2 - seg.y1, seg.x2 - seg.x1) * 180) / Math.PI;
                    return (
                      <div
                        key={`${annot.id}-callout-hit-${sIdx}`}
                        className={`absolute ${bypassHit ? 'pointer-events-none' : 'pointer-events-auto cursor-move'}`}
                        style={{
                          left: `${seg.x1}px`,
                          top: `${seg.y1 - hitHalf}px`,
                          width: `${segLen}px`,
                          height: `${hitHalf * 2}px`,
                          transformOrigin: `0 ${hitHalf}px`,
                          transform: `rotate(${segDeg}deg)`,
                        }}
                        onPointerEnter={() => {
                          if (!bypassHit) setHoveredAnnotId(annot.id);
                        }}
                        onPointerLeave={() =>
                          setHoveredAnnotId((prev) => (prev === annot.id ? null : prev))
                        }
                        onPointerDown={(e) => startMoveAnnotation(e, annot)}
                        onContextMenu={(e) => {
                          if (bypassHit) return;
                          e.preventDefault();
                          e.stopPropagation();
                          onSelectAnnotations([annot.id]);
                          onAnnotationContextMenu(e, annot);
                        }}
                      />
                    );
                  });
                })()
              : null;

          if (annot.type === 'textbox' || annot.type === 'callout') {
            const geom = resolveRotatedBoxGeometry(annot, baseSize.width, baseSize.height);
            const boxM = computeTextboxBoxMetrics(annot, geom.localWidthPt, geom.localHeightPt);
            const localW = Math.max(TEXTBOX_MIN_SIZE_PT * scale, geom.localWidthPt * scale);
            const localH = Math.max(TEXTBOX_MIN_SIZE_PT * scale, geom.localHeightPt * scale);
            const aabbW = Math.max(TEXTBOX_MIN_SIZE_PT * scale, geom.aabbWidthPt * scale);
            const aabbH = Math.max(TEXTBOX_MIN_SIZE_PT * scale, geom.aabbHeightPt * scale);
            const aabbLeft = geom.centerXPt * scale - aabbW / 2;
            const aabbTop = geom.centerYPt * scale - aabbH / 2;
            const localLeft = geom.centerXPt * scale - localW / 2;
            const localTop = geom.centerYPt * scale - localH / 2;
            const rotDeg = geom.rotationCwDeg;

            return (
              <React.Fragment key={annot.id}>
                {calloutLeaderHits}
                <div
                  data-rich-text-editing-annot={isEditing ? annot.id : undefined}
                  className={`absolute ${bypassHit ? 'pointer-events-none' : 'pointer-events-auto'}`}
                  style={{
                    boxSizing: 'border-box',
                    left: `${localLeft}px`,
                    top: `${localTop}px`,
                    width: `${localW}px`,
                    height: `${localH}px`,
                    boxShadow: boxShadowStyle,
                    outline: boxOutlineStyle,
                    outlineOffset: boxOutlineOffset,
                    transform: rotDeg ? `rotate(${rotDeg}deg)` : undefined,
                    transformOrigin: 'center center',
                    border:
                      boxM.borderPt > 0
                        ? `${Math.max(1, boxM.borderPt * scale)}px ${
                            annot.style.lineStyle === 'dashed'
                              ? 'dashed'
                              : annot.style.lineStyle === 'dotted'
                              ? 'dotted'
                              : 'solid'
                          } ${toRgba(annot.style.strokeColor, borderOp) || annot.style.strokeColor}`
                        : undefined,
                    backgroundColor: hasFill ? toRgba(annot.style.fillColor, fillOp) : undefined,
                    padding: `${boxM.innerPaddingPt * scale}px`,
                    cursor: bypassHit ? undefined : isEditing ? 'text' : 'move',
                  }}
                  onPointerEnter={() => {
                    if (!bypassHit) setHoveredAnnotId(annot.id);
                  }}
                  onPointerLeave={() =>
                    setHoveredAnnotId((prev) => (prev === annot.id ? null : prev))
                  }
                  onPointerDown={(e) => startMoveAnnotation(e, annot)}
                  onDoubleClick={(e) => {
                    if (bypassHit) return;
                    e.stopPropagation();
                    onSelectAnnotations([annot.id]);
                    setEditingAnnotId(annot.id);
                  }}
                  onContextMenu={(e) => {
                    if (bypassHit) return;
                    e.preventDefault();
                    e.stopPropagation();
                    onSelectAnnotations([annot.id]);
                    onAnnotationContextMenu(e, annot);
                  }}
                >
                  <RichTextInlineEditor
                    annot={annot}
                    scale={scale}
                    fitScale={1}
                    pageWidthPt={baseSize.width}
                    pageHeightPt={baseSize.height}
                    forceWrap={
                      annot.type === 'textbox' && Boolean(toolSnapSettings.textbox?.circleSnapEnabled)
                    }
                    isEditing={isEditing}
                    focusNonce={
                      focusTextareaRequest?.annotId === annot.id ? focusTextareaRequest.nonce : null
                    }
                    restoreFocusNonce={isEditing ? restoreRichTextFocusNonce : null}
                    onCommit={(nextText, nextRuns) => {
                      const textboxSquareMode = Boolean(toolSnapSettings.textbox?.circleSnapEnabled);
                      const nextSquareWrap =
                        annot.type === 'textbox'
                          ? textboxSquareMode
                            ? true
                            : annot.style.autoGrowRight
                            ? false
                            : annot.squareWrap
                          : annot.squareWrap;
                      const candidate: PdfAnnotation = {
                        ...annot,
                        text: nextText,
                        runs: nextRuns,
                        ...(annot.type === 'textbox' ? { squareWrap: nextSquareWrap } : {}),
                      };
                      const growPatch = computeTextboxAutoGrowPatch(
                        candidate,
                        baseSize.width,
                        baseSize.height,
                        annot.type === 'textbox' && textboxSquareMode
                      );
                      if (textEditHistoryRecordedRef.current !== annot.id) {
                        onBeginAnnotationEdit?.();
                        textEditHistoryRecordedRef.current = annot.id;
                      }
                      onUpdateAnnotation(
                        annot.id,
                        {
                          text: nextText,
                          runs: nextRuns,
                          ...(annot.type === 'textbox' ? { squareWrap: nextSquareWrap } : {}),
                          ...(growPatch || {}),
                        },
                        { skipHistory: true }
                      );
                    }}
                    onExit={() => {
                      if (textEditHistoryRecordedRef.current === annot.id) {
                        textEditHistoryRecordedRef.current = null;
                      }
                      setEditingAnnotId((cur) => (cur === annot.id ? null : cur));
                    }}
                    onManualEdit={() => onManualTextEdit(annot.id)}
                    onSelectionChange={onRichTextSelectionChange}
                    onShortcut={(kind, sel) => onRichTextShortcut(annot.id, kind, sel)}
                    onSanitizationNotice={onSanitizationNotice}
                  />
                </div>
                {isSelected && !isEditing && !bypassHit && (
                  <div
                    className="absolute pointer-events-none"
                    style={{
                      left: `${aabbLeft}px`,
                      top: `${aabbTop}px`,
                      width: `${aabbW}px`,
                      height: `${aabbH}px`,
                    }}
                  >
                    {(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as HandleDir[]).map((dir) => {
                      const posStyle: React.CSSProperties = {};
                      if (dir.includes('n')) posStyle.top = '-5px';
                      else if (dir.includes('s')) posStyle.bottom = '-5px';
                      else posStyle.top = 'calc(50% - 5px)';

                      if (dir.includes('w')) posStyle.left = '-5px';
                      else if (dir.includes('e')) posStyle.right = '-5px';
                      else posStyle.left = 'calc(50% - 5px)';

                      const cur =
                        dir === 'nw' || dir === 'se'
                          ? 'nwse-resize'
                          : dir === 'ne' || dir === 'sw'
                          ? 'nesw-resize'
                          : dir === 'n' || dir === 's'
                          ? 'ns-resize'
                          : 'ew-resize';

                      return (
                        <div
                          key={dir}
                          onPointerDown={(e) => startResizeHandle(e, annot, dir)}
                          className="absolute w-2.5 h-2.5 bg-white border border-blue-600 rounded-[2px] shadow-sm pointer-events-auto"
                          style={{
                            ...posStyle,
                            cursor: cur,
                            zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE,
                          }}
                        />
                      );
                    })}
                    {annot.type === 'callout' &&
                      annot.pointerX !== undefined &&
                      annot.pointerY !== undefined && (
                        <div
                          onPointerDown={(e) => startResizeHandle(e, annot, 'ptr')}
                          className="absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full bg-red-500 border-2 border-white shadow pointer-events-auto cursor-grab"
                          style={{
                            left: `${annot.pointerX * widthPx - aabbLeft}px`,
                            top: `${annot.pointerY * heightPx - aabbTop}px`,
                            zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_POINTER_HANDLE,
                          }}
                        />
                      )}
                  </div>
                )}
              </React.Fragment>
            );
          }

          const twRotDeg = twLocal ? twLocal.rotDeg : 0;
          const twRawAabbW = annot.width * widthPx;
          const twRawAabbH = annot.height * heightPx;
          const twRawLocalW =
            twLocal && (twRotDeg === 90 || twRotDeg === 270) ? twRawAabbH : twRawAabbW;
          const twRawLocalH =
            twLocal && (twRotDeg === 90 || twRotDeg === 270) ? twRawAabbW : twRawAabbH;
          const twCx = (annot.x + annot.width / 2) * widthPx;
          const twCy = (annot.y + annot.height / 2) * heightPx;
          const divLeft = annot.type === 'typewriter' && twRotDeg !== 0 ? twCx - twRawLocalW / 2 : x;
          const divTop = annot.type === 'typewriter' && twRotDeg !== 0 ? twCy - twRawLocalH / 2 : y;
          const divWidth =
            annot.type === 'typewriter' && twRotDeg !== 0 ? Math.max(12, twRawLocalW) : w;
          const divMinOrFixedH =
            annot.type === 'typewriter' && twRotDeg !== 0 ? Math.max(12, twRawLocalH) : h;
          const isViewportAabbSvgShape =
            annot.type === 'highlight' ||
            annot.type === 'area-highlight' ||
            annot.type === 'rect' ||
            annot.type === 'oval' ||
            annot.type === 'cloud' ||
            annot.type === 'checkmark' ||
            annot.type === 'ink';
          const divTransform =
            annot.type === 'typewriter'
              ? twRotDeg
                ? `rotate(${twRotDeg}deg)`
                : undefined
              : isViewportAabbSvgShape
              ? undefined
              : annot.rotation
              ? `rotate(${annot.rotation}deg)`
              : undefined;
          const divTransformOrigin =
            annot.type === 'typewriter' && twRotDeg !== 0
              ? `${twRawLocalW / 2}px ${twRawLocalH / 2}px`
              : undefined;
          const renderHandlesOutsideRotatedBox =
            annot.type === 'typewriter' && twRotDeg !== 0;

          return (
            <React.Fragment key={annot.id}>
              {calloutLeaderHits}
              <div
                data-rich-text-editing-annot={isEditing ? annot.id : undefined}
                className={`absolute ${bypassHit ? 'pointer-events-none' : 'pointer-events-auto'}`}
                style={{
                  boxSizing: 'border-box',
                  left: `${divLeft}px`,
                  top: `${divTop}px`,
                  width: `${divWidth}px`,
                  height: useAutoLegacyTypewriterHeight ? 'auto' : `${divMinOrFixedH}px`,
                  minHeight: useAutoLegacyTypewriterHeight ? `${divMinOrFixedH}px` : undefined,
                  boxShadow: boxShadowStyle,
                  outline: boxOutlineStyle,
                  outlineOffset: boxOutlineOffset,
                  transform: divTransform,
                  transformOrigin: divTransformOrigin,
                  border:
                    isTextBox && hasBorder
                      ? `${Math.max(1, (annot.style.strokeWidth ?? 1.5) * scale)}px ${
                          annot.style.lineStyle === 'dashed'
                            ? 'dashed'
                            : annot.style.lineStyle === 'dotted'
                            ? 'dotted'
                            : 'solid'
                        } ${toRgba(annot.style.strokeColor, borderOp) || annot.style.strokeColor}`
                      : annot.type === 'form-textfield'
                      ? `1px solid ${
                          annot.style.strokeColor && annot.style.strokeColor !== 'transparent'
                            ? annot.style.strokeColor
                            : '#94A3B8'
                        }`
                      : undefined,
                  backgroundColor:
                    isTextBox && hasFill
                      ? toRgba(annot.style.fillColor, fillOp)
                      : annot.type === 'form-textfield'
                      ? annot.style.fillColor && annot.style.fillColor !== 'transparent'
                        ? toRgba(annot.style.fillColor, fillOp || 0.88)
                        : 'rgba(239, 246, 255, 0.85)'
                      : undefined,
                  padding: annot.type === 'typewriter' ? `0 ${2 * scale}px` : undefined,
                  cursor: bypassHit ? undefined : isEditing ? 'text' : 'move',
                }}
                onPointerEnter={() => {
                  if (!bypassHit) setHoveredAnnotId(annot.id);
                }}
                onPointerLeave={() => setHoveredAnnotId((prev) => (prev === annot.id ? null : prev))}
                onPointerDown={(e) => startMoveAnnotation(e, annot)}
              onDoubleClick={(e) => {
                if (bypassHit) return;
                if (isTextBox || annot.type === 'form-textfield') {
                  e.stopPropagation();
                  onSelectAnnotations([annot.id]);
                  setEditingAnnotId(annot.id);
                }
              }}
              onContextMenu={(e) => {
                if (bypassHit) return;
                e.preventDefault();
                e.stopPropagation();
                onSelectAnnotations([annot.id]);
                onAnnotationContextMenu(e, annot);
              }}
            >
              {isTextBox && (
                <RichTextInlineEditor
                  annot={annot}
                  scale={scale}
                  fitScale={typewriterFitScale}
                  isEditing={isEditing}
                  focusNonce={focusTextareaRequest?.annotId === annot.id ? focusTextareaRequest.nonce : null}
                  restoreFocusNonce={isEditing ? restoreRichTextFocusNonce : null}
                  onCommit={(nextText, nextRuns) => {
                    const candidate: PdfAnnotation = {
                      ...annot,
                      text: nextText,
                      runs: nextRuns,
                    };
                    const growPatch =
                      annot.type === 'typewriter'
                        ? computeTypewriterTypingPatch(
                            annot,
                            candidate,
                            baseSize.width,
                            baseSize.height
                          )
                        : computeTextboxAutoGrowPatch(
                            candidate,
                            baseSize.width,
                            baseSize.height
                          );
                    if (textEditHistoryRecordedRef.current !== annot.id) {
                      onBeginAnnotationEdit?.();
                      textEditHistoryRecordedRef.current = annot.id;
                    }
                    onUpdateAnnotation(
                      annot.id,
                      {
                        text: nextText,
                        runs: nextRuns,
                        ...(growPatch || {}),
                      },
                      { skipHistory: true }
                    );
                  }}
                  onExit={() => {
                    if (textEditHistoryRecordedRef.current === annot.id) {
                      textEditHistoryRecordedRef.current = null;
                    }
                    setEditingAnnotId((cur) => (cur === annot.id ? null : cur));
                  }}
                  onManualEdit={() => onManualTextEdit(annot.id)}
                  onSelectionChange={onRichTextSelectionChange}
                  onShortcut={(kind, sel) => onRichTextShortcut(annot.id, kind, sel)}
                  onSanitizationNotice={onSanitizationNotice}
                />
              )}

              {annot.type === 'form-textfield' && (
                <input
                  type={annot.formField?.password ? 'password' : 'text'}
                  value={annot.text || ''}
                  readOnly={Boolean(annot.formField?.readOnly)}
                  maxLength={annot.formField?.maxLength}
                  placeholder={annot.fieldName || 'Text Field'}
                  onPointerDown={(e) => {
                    if (isSelected) e.stopPropagation();
                  }}
                  onBlur={() => {
                    if (textEditHistoryRecordedRef.current === annot.id) {
                      textEditHistoryRecordedRef.current = null;
                    }
                  }}
                  onChange={(e) => {
                    const san = sanitizeTextForWinAnsiDetailed(e.target.value, { preserveTabs: false });
                    if (san.changed) {
                      const toast = formatSanitizationToast(san);
                      if (toast) onSanitizationNotice(toast);
                    }
                    if (textEditHistoryRecordedRef.current !== annot.id) {
                      onBeginAnnotationEdit?.();
                      textEditHistoryRecordedRef.current = annot.id;
                    }
                    onUpdateAnnotation(annot.id, { text: san.text }, { skipHistory: true });
                  }}
                  className="w-full h-full bg-transparent outline-none px-1.5"
                  style={{
                    fontFamily: resolveCanvasFontFamily(annot.style.fontFamily),
                    fontSize: `${formFontSizePt * scale}px`,
                    color: annot.style.textColor || '#0F172A',
                    textAlign: annot.style.textAlign || 'left',
                  }}
                />
              )}

              {(annot.type === 'signature' || annot.type === 'image-stamp') && (
                <div className="w-full h-full flex items-center justify-center overflow-hidden">
                  {symbolDef ? (
                    <StampSymbolSvg
                      symbol={symbolDef}
                      color={annot.style.textColor || annot.style.strokeColor}
                      opacity={annot.style.textOpacity ?? annot.style.opacity ?? 1}
                    />
                  ) : annot.imageDataUrl ? (
                    <img
                      src={annot.imageDataUrl}
                      alt={annot.text || 'Stamp'}
                      draggable={false}
                      className="w-full h-full object-contain pointer-events-none"
                      style={{ opacity: annot.style.opacity ?? 1 }}
                    />
                  ) : (
                    (() => {
                      const masterOp = annot.style.opacity ?? 1;
                      const borderRgba = stampColorToRgba(
                        annot.style.strokeColor,
                        (annot.style.borderOpacity ?? 1) * masterOp,
                        '#DC2626'
                      );
                      const fillRgba = stampColorToRgba(
                        annot.style.fillColor,
                        (annot.style.fillOpacity ?? 1) * masterOp,
                        'transparent'
                      );
                      const textRgba = stampColorToRgba(
                        annot.style.textColor || annot.style.strokeColor || '#DC2626',
                        (annot.style.textOpacity ?? 1) * masterOp,
                        '#DC2626'
                      );
                      return (
                        <div
                          className="w-full h-full flex items-center justify-center font-bold uppercase tracking-wider px-1 text-center"
                          style={{
                            boxSizing: 'border-box',
                            border: hasBorder
                              ? `${Math.max(1, (annot.style.strokeWidth ?? 2) * scale)}px solid ${borderRgba}`
                              : undefined,
                            backgroundColor: hasFill ? fillRgba : undefined,
                            color: textRgba,
                            fontSize: `${(annot.style.fontSize || 12) * scale}px`,
                          }}
                        >
                          {annot.text || 'STAMP'}
                        </div>
                      );
                    })()
                  )}
                </div>
              )}

              {/* Selection Resize Handles (inside div when unrotated) */}
              {isSelected && !isEditing && !bypassHit && !renderHandlesOutsideRotatedBox && (
                <>
                  {(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as HandleDir[]).map((dir) => {
                    const posStyle: React.CSSProperties = {};
                    if (dir.includes('n')) posStyle.top = '-5px';
                    else if (dir.includes('s')) posStyle.bottom = '-5px';
                    else posStyle.top = 'calc(50% - 5px)';

                    if (dir.includes('w')) posStyle.left = '-5px';
                    else if (dir.includes('e')) posStyle.right = '-5px';
                    else posStyle.left = 'calc(50% - 5px)';

                    const cur =
                      dir === 'nw' || dir === 'se'
                        ? 'nwse-resize'
                        : dir === 'ne' || dir === 'sw'
                        ? 'nesw-resize'
                        : dir === 'n' || dir === 's'
                        ? 'ns-resize'
                        : 'ew-resize';

                    return (
                      <div
                        key={dir}
                        onPointerDown={(e) => startResizeHandle(e, annot, dir)}
                        className="absolute w-2.5 h-2.5 bg-white border border-blue-600 rounded-[2px] shadow-sm pointer-events-auto"
                        style={{
                          ...posStyle,
                          cursor: cur,
                          zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE,
                        }}
                      />
                    );
                  })}
                  {annot.horizontalCenterLocked !== undefined && (
                    <button
                      type="button"
                      data-tag-lock-toggle="true"
                      onPointerDown={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onBeginAnnotationEdit?.();
                        if (annot.horizontalCenterLocked) {
                          onUpdateAnnotation(
                            annot.id,
                            { horizontalCenterLocked: false },
                            { skipHistory: true }
                          );
                        } else {
                          const centeredX = Math.max(
                            0,
                            Math.min(1 - annot.width, (1 - annot.width) / 2)
                          );
                          onUpdateAnnotation(
                            annot.id,
                            { horizontalCenterLocked: true, x: centeredX },
                            { skipHistory: true }
                          );
                        }
                      }}
                      title={
                        annot.horizontalCenterLocked
                          ? 'Horizontally locked to page center — click to unlock free dragging'
                          : 'Horizontal movement unlocked — click to snap & lock to page center'
                      }
                      aria-label={
                        annot.horizontalCenterLocked
                          ? 'Unlock horizontal tag movement'
                          : 'Lock tag to horizontal page center'
                      }
                      className={`absolute flex items-center justify-center w-6 h-6 rounded-full border shadow-md pointer-events-auto transition-colors ${
                        annot.horizontalCenterLocked
                          ? 'bg-amber-500 text-white border-amber-600 hover:bg-amber-600'
                          : 'bg-white text-slate-700 border-slate-300 hover:text-blue-600 hover:border-blue-500'
                      }`}
                      style={{
                        ...(divLeft + divWidth + 34 <= widthPx
                          ? { left: 'calc(100% + 8px)' }
                          : { right: 'calc(100% + 8px)' }),
                        top: '50%',
                        transform: 'translateY(-50%)',
                        zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE + 2,
                      }}
                    >
                      {annot.horizontalCenterLocked ? (
                        <Lock className="w-3 h-3" />
                      ) : (
                        <Unlock className="w-3 h-3" />
                      )}
                    </button>
                  )}
                </>
              )}
              </div>
              {isSelected && !isEditing && !bypassHit && renderHandlesOutsideRotatedBox && (
                <div
                  className="absolute pointer-events-none"
                  style={{
                    left: `${x}px`,
                    top: `${y}px`,
                    width: `${w}px`,
                    height: `${h}px`,
                  }}
                >
                  {(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as HandleDir[]).map((dir) => {
                    const posStyle: React.CSSProperties = {};
                    if (dir.includes('n')) posStyle.top = '-5px';
                    else if (dir.includes('s')) posStyle.bottom = '-5px';
                    else posStyle.top = 'calc(50% - 5px)';

                    if (dir.includes('w')) posStyle.left = '-5px';
                    else if (dir.includes('e')) posStyle.right = '-5px';
                    else posStyle.left = 'calc(50% - 5px)';

                    const cur =
                      dir === 'nw' || dir === 'se'
                        ? 'nwse-resize'
                        : dir === 'ne' || dir === 'sw'
                        ? 'nesw-resize'
                        : dir === 'n' || dir === 's'
                        ? 'ns-resize'
                        : 'ew-resize';

                    return (
                      <div
                        key={dir}
                        onPointerDown={(e) => startResizeHandle(e, annot, dir)}
                        className="absolute w-2.5 h-2.5 bg-white border border-blue-600 rounded-[2px] shadow-sm pointer-events-auto"
                        style={{
                          ...posStyle,
                          cursor: cur,
                          zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE,
                        }}
                      />
                    );
                  })}
                  {annot.horizontalCenterLocked !== undefined && (
                    <button
                      type="button"
                      data-tag-lock-toggle="true"
                      onPointerDown={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onBeginAnnotationEdit?.();
                        if (annot.horizontalCenterLocked) {
                          onUpdateAnnotation(
                            annot.id,
                            { horizontalCenterLocked: false },
                            { skipHistory: true }
                          );
                        } else {
                          const centeredX = Math.max(
                            0,
                            Math.min(1 - annot.width, (1 - annot.width) / 2)
                          );
                          onUpdateAnnotation(
                            annot.id,
                            { horizontalCenterLocked: true, x: centeredX },
                            { skipHistory: true }
                          );
                        }
                      }}
                      title={
                        annot.horizontalCenterLocked
                          ? 'Horizontally locked to page center — click to unlock free dragging'
                          : 'Horizontal movement unlocked — click to snap & lock to page center'
                      }
                      aria-label={
                        annot.horizontalCenterLocked
                          ? 'Unlock horizontal tag movement'
                          : 'Lock tag to horizontal page center'
                      }
                      className={`absolute flex items-center justify-center w-6 h-6 rounded-full border shadow-md pointer-events-auto transition-colors ${
                        annot.horizontalCenterLocked
                          ? 'bg-amber-500 text-white border-amber-600 hover:bg-amber-600'
                          : 'bg-white text-slate-700 border-slate-300 hover:text-blue-600 hover:border-blue-500'
                      }`}
                      style={{
                        ...(x + w + 34 <= widthPx
                          ? { left: 'calc(100% + 8px)' }
                          : { right: 'calc(100% + 8px)' }),
                        top: '50%',
                        transform: 'translateY(-50%)',
                        zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE + 2,
                      }}
                    >
                      {annot.horizontalCenterLocked ? (
                        <Lock className="w-3 h-3" />
                      ) : (
                        <Unlock className="w-3 h-3" />
                      )}
                    </button>
                  )}
                </div>
              )}
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
};