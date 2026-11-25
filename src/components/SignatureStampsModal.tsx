import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Crop,
  Edit3,
  Eraser,
  Eye,
  EyeOff,
  GripHorizontal,
  Image as ImageIcon,
  Link,
  Lock,
  Maximize2,
  Minimize2,
  PenTool,
  Plus,
  RotateCcw,
  Search,
  Stamp,
  Trash2,
  Type,
  Unlink,
  Unlock,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { PredefinedStamp } from '../types/pdf';
import {
  NormalizedCropBox,
  RgbaColor,
  applySignatureBackgroundCleanup,
  createScaledCanvas,
  exportCroppedSignatureDataUrl,
  loadImageElement,
  renderCleanedImageRegion,
  trimTransparentCanvas,
} from '../utils/signatureCleanup';
import { loadCalNudgeStepPx, saveCalNudgeStepPx } from '../utils/settingsPersistence';
import {
  STAMP_SYMBOLS,
  StampSymbolCategory,
  getStampSymbolById,
  searchStampSymbols,
  stampColorToRgba,
} from '../utils/stampSymbols';
import { StampSymbolSvg } from './StampSymbolSvg';
import { MsPaintColorPicker } from './MsPaintColorPicker';
import { OVERLAY_TIER_Z, OverlayPortal } from '../utils/uiStacking';

interface SignatureStampsModalProps {
  scope: 'signature' | 'stamp';
  stamps: PredefinedStamp[];
  activeStampId: string | null;
  onChangeStamps: (next: PredefinedStamp[]) => void;
  onSelectAndArmStamp: (stamp: PredefinedStamp) => void;
  onClose: () => void;
}

type ModalMode =
  | 'list'
  | 'edit-item'
  | 'add-stamp'
  | 'sig-pick'
  | 'sig-draw'
  | 'sig-type'
  | 'sig-picture'
  | 'sig-calibrate';

interface CalibrationDraft {
  editingId: string | null;
  label: string;
  imageDataUrl: string;
  naturalWidth: number;
  naturalHeight: number;
  writingLineOffsetY: number;
  centerOffsetX: number;
  autoShrink: boolean;
  autoExpand: boolean;
  defaultWidthPt: number;
  defaultHeightPt: number;
  backMode: 'sig-draw' | 'sig-type' | 'sig-picture' | 'edit-item' | 'list';
}

const SIGNATURE_FONTS: Array<{ id: string; label: string; cssFamily: string; category: string }> = [
  { id: 'great-vibes', label: 'Great Vibes', cssFamily: '"Great Vibes", cursive', category: 'Formal Script' },
  { id: 'dancing-script', label: 'Dancing Script', cssFamily: '"Dancing Script", cursive', category: 'Natural Flow' },
  { id: 'alex-brush', label: 'Alex Brush', cssFamily: '"Alex Brush", cursive', category: 'Brush Script' },
  { id: 'allura', label: 'Allura', cssFamily: '"Allura", cursive', category: 'Calligraphy' },
  { id: 'sacramento', label: 'Sacramento', cssFamily: '"Sacramento", cursive', category: 'Monoline' },
  { id: 'satisfy', label: 'Satisfy', cssFamily: '"Satisfy", cursive', category: 'Sharp Pen' },
  { id: 'pacifico', label: 'Pacifico', cssFamily: '"Pacifico", cursive', category: 'Bold Script' },
  { id: 'caveat', label: 'Caveat', cssFamily: '"Caveat", cursive', category: 'Handwritten' },
  { id: 'georgia', label: 'Georgia Italic', cssFamily: 'Georgia, "Times New Roman", serif', category: 'Classic Serif' },
  { id: 'times', label: 'Times Serif', cssFamily: '"Times New Roman", Times, serif', category: 'Editorial' },
  { id: 'helvetica', label: 'Clean Sans', cssFamily: 'Helvetica, Arial, sans-serif', category: 'Block Print' },
];

const INK_COLORS = ['#0F172A', '#1E3A8A', '#1D4ED8', '#DC2626', '#15803D', '#6D28D9'];
const STAMP_COLOR_PRESETS = ['#0F172A', '#DC2626', '#2563EB', '#16A34A', '#D97706', '#7C3AED'];
const STAMP_BG_COLOR_PRESETS = ['#FFFFFF', '#FEF08A', '#DBEAFE', '#DCFCE7', '#FEE2E2', '#0F172A', 'transparent'];
const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, #e2e8f0 25%, transparent 25%), linear-gradient(-45deg, #e2e8f0 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e2e8f0 75%), linear-gradient(-45deg, transparent 75%, #e2e8f0 75%)',
  backgroundSize: '12px 12px',
  backgroundPosition: '0 0, 0 6px, 6px -6px, -6px 0',
  backgroundColor: '#ffffff',
};
const STAMP_TEMPLATES = [
  { label: 'Approved Stamp', text: 'APPROVED', color: '#16A34A' },
  { label: 'Reviewed Stamp', text: 'REVIEWED', color: '#2563EB' },
  { label: 'Confidential Stamp', text: 'CONFIDENTIAL', color: '#DC2626' },
  { label: 'Received Stamp', text: 'RECEIVED', color: '#0F172A' },
  { label: 'Draft Stamp', text: 'DRAFT', color: '#D97706' },
  { label: 'Today Date Stamp', text: new Date().toISOString().slice(0, 10), color: '#0F172A' },
];

type PreviewBgMode = 'lime' | 'checker' | 'white';

const TextStampSnapAimingSection: React.FC<{
  snapWritingLine: boolean;
  snapBorders: boolean;
  borderSnapAlign: 'center' | 'outer-edge';
  borderHidden: boolean;
  borderAccentColor: string;
  onChangeSnapWritingLine: (next: boolean) => void;
  onChangeSnapBorders: (next: boolean) => void;
  onChangeBorderSnapAlign: (next: 'center' | 'outer-edge') => void;
}> = ({
  snapWritingLine,
  snapBorders,
  borderSnapAlign,
  borderHidden,
  borderAccentColor,
  onChangeSnapWritingLine,
  onChangeSnapBorders,
  onChangeBorderSnapAlign,
}) => {
  const strokeCol =
    borderAccentColor && borderAccentColor !== 'transparent' ? borderAccentColor : '#2563EB';
  return (
    <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-2">
      <div className="text-[11px] font-semibold text-slate-800">Snap Aiming</div>
      <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
        <input
          type="checkbox"
          checked={snapWritingLine}
          onChange={(e) => onChangeSnapWritingLine(e.target.checked)}
          className="accent-blue-600 mt-0.5"
        />
        <span>
          <strong>Snap Writing Line</strong> — aims the stamp&apos;s internal text baseline at PDF writing lines / baselines.
        </span>
      </label>
      <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
        <input
          type="checkbox"
          checked={snapBorders}
          onChange={(e) => onChangeSnapBorders(e.target.checked)}
          className="accent-blue-600 mt-0.5"
        />
        <span>
          <strong>Snap Borders</strong> — aims the stamp&apos;s top, bottom, left, and right borders at PDF lines and text edges.
        </span>
      </label>

      {snapBorders && borderHidden && (
        <div className="ml-5 px-2 py-1 rounded bg-amber-50 border border-amber-200 text-[11px] font-medium text-amber-800">
          Border is hidden — snapping will align using the invisible box edges.
        </div>
      )}

      {snapBorders && (
        <div className="ml-5 pt-0.5 space-y-1">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            Border Alignment on PDF Lines
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => onChangeBorderSnapAlign('center')}
              className={`flex items-center gap-2 px-2 py-1.5 rounded border text-left transition-colors ${
                borderSnapAlign === 'center'
                  ? 'bg-blue-50 border-blue-500 text-blue-900 ring-1 ring-blue-300'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
              title="Aligns the center of the stamp border stroke onto the center of the PDF line"
            >
              <svg
                width="36"
                height="20"
                viewBox="0 0 36 20"
                fill="none"
                className="shrink-0 rounded bg-white border border-slate-200"
                aria-hidden="true"
              >
                {/* Dark gray PDF horizontal line */}
                <line x1="2" y1="14" x2="34" y2="14" stroke="#334155" strokeWidth="2.2" />
                {/* Stamp border centered over PDF line (y=3..14 -> bottom stroke centered at y=14) */}
                <rect
                  x="8"
                  y="3.5"
                  width="20"
                  height="10.5"
                  fill="rgba(37, 99, 235, 0.08)"
                  stroke={strokeCol}
                  strokeWidth="2.2"
                />
                {/* Centerline alignment indicator */}
                <line
                  x1="6"
                  y1="14"
                  x2="30"
                  y2="14"
                  stroke="#06B6D4"
                  strokeWidth="0.9"
                  strokeDasharray="2 1.5"
                />
              </svg>
              <div className="min-w-0">
                <div className="text-[11px] font-semibold leading-tight">Align Centers</div>
                <div className="text-[9px] text-slate-500 leading-tight truncate">
                  Stroke center on line
                </div>
              </div>
            </button>
            <button
              type="button"
              onClick={() => onChangeBorderSnapAlign('outer-edge')}
              className={`flex items-center gap-2 px-2 py-1.5 rounded border text-left transition-colors ${
                borderSnapAlign === 'outer-edge'
                  ? 'bg-blue-50 border-blue-500 text-blue-900 ring-1 ring-blue-300'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
              title="Places the outer edge of the stamp border flush against the edge of the PDF line (no overlap)"
            >
              <svg
                width="36"
                height="20"
                viewBox="0 0 36 20"
                fill="none"
                className="shrink-0 rounded bg-white border border-slate-200"
                aria-hidden="true"
              >
                {/* Dark gray PDF horizontal line (top edge at y=15) */}
                <line x1="2" y1="16.1" x2="34" y2="16.1" stroke="#334155" strokeWidth="2.2" />
                {/* Stamp border resting flush on top of PDF line (bottom outer edge at y=15, zero overlap) */}
                <rect
                  x="8"
                  y="3.5"
                  width="20"
                  height="10.4"
                  fill="rgba(37, 99, 235, 0.08)"
                  stroke={strokeCol}
                  strokeWidth="2.2"
                />
                {/* Flush contact line */}
                <line
                  x1="6"
                  y1="15"
                  x2="30"
                  y2="15"
                  stroke="#06B6D4"
                  strokeWidth="0.8"
                  strokeDasharray="2 1.5"
                />
              </svg>
              <div className="min-w-0">
                <div className="text-[11px] font-semibold leading-tight">Sit Edge on Line</div>
                <div className="text-[9px] text-slate-500 leading-tight truncate">
                  Outer edge flush
                </div>
              </div>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

const SymbolCellCenterStage: React.FC<{
  symbolDef?: ReturnType<typeof getStampSymbolById>;
  imageDataUrl?: string;
  label?: string;
  color: string;
  opacity: number;
  aspectRatio: number;
  cellCenterOffsetX: number;
  cellCenterOffsetY: number;
  onChange: (nextX: number, nextY: number) => void;
}> = ({
  symbolDef,
  imageDataUrl,
  label,
  color,
  opacity,
  aspectRatio,
  cellCenterOffsetX,
  cellCenterOffsetY,
  onChange,
}) => {
  const STAGE_SIZE = 156;
  const STAGE_CENTER = STAGE_SIZE / 2; // 78
  const SYM_H = 84;
  const SYM_W = Math.max(24, Math.min(130, Math.round(SYM_H * aspectRatio)));
  const OUTER_SIZE = 84;
  const INNER_SIZE = 42;

  const dragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const clampOffset = (val: number) =>
    Number(Math.max(-0.25, Math.min(1.25, val)).toFixed(3));

  const symLeft = STAGE_CENTER - cellCenterOffsetX * SYM_W;
  const symTop = STAGE_CENTER - cellCenterOffsetY * SYM_H;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.focus();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: cellCenterOffsetX,
      origY: cellCenterOffsetY,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    const nextX = clampOffset(d.origX - dx / SYM_W);
    const nextY = clampOffset(d.origY - dy / SYM_H);
    onChange(nextX, nextY);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    let dirX = 0;
    let dirY = 0;
    if (e.key === 'ArrowLeft') dirX = -1;
    else if (e.key === 'ArrowRight') dirX = 1;
    else if (e.key === 'ArrowUp') dirY = -1;
    else if (e.key === 'ArrowDown') dirY = 1;
    else return;

    e.preventDefault();
    e.stopPropagation();
    const step = e.shiftKey ? 5 : 1;
    const nextX = clampOffset(cellCenterOffsetX - (dirX * step) / SYM_W);
    const nextY = clampOffset(cellCenterOffsetY - (dirY * step) / SYM_H);
    onChange(nextX, nextY);
  };

  return (
    <div className="p-2.5 rounded-md border border-slate-200 bg-slate-50 flex flex-col gap-2">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-1.5">
          <div className="text-[11px] font-semibold text-slate-800">Cell Center Point</div>
          <button
            type="button"
            onClick={() => onChange(0.5, 0.5)}
            className="px-2 py-0.5 text-[10px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded shrink-0"
          >
            Reset Center
          </button>
        </div>
        <div className="flex items-center justify-between gap-1.5">
          <div className="text-[10px] text-slate-500 leading-tight">
            Drag symbol to center in squares (arrows nudge).
          </div>
          <span className="text-[10px] font-mono tabular-nums text-slate-600 bg-white px-1.5 py-0.5 rounded border border-slate-200 shrink-0">
            X:{Math.round(cellCenterOffsetX * 100)}% · Y:{Math.round(cellCenterOffsetY * 100)}%
          </span>
        </div>
      </div>

      <div className="flex-1 flex items-center justify-center py-1">
        <div
          tabIndex={0}
          role="slider"
          aria-label="Cell Center Snap Point — drag symbol or use arrow keys to center"
          style={{
            ...CHECKERBOARD_STYLE,
            width: STAGE_SIZE,
            height: STAGE_SIZE,
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onKeyDown={handleKeyDown}
          className="relative overflow-hidden rounded border border-slate-300 select-none touch-none cursor-grab active:cursor-grabbing focus:outline-none focus:ring-2 focus:ring-blue-500/50"
          title="Drag the symbol to visually center it inside the squares. Use Arrow keys (Shift+Arrow for 5px) to nudge."
        >
          {/* Draggable Symbol Preview */}
          <div
            className="absolute pointer-events-none"
            style={{
              left: symLeft,
              top: symTop,
              width: SYM_W,
              height: SYM_H,
            }}
          >
            {symbolDef ? (
              <StampSymbolSvg
                symbol={symbolDef}
                color={color}
                opacity={opacity}
                className="w-full h-full block pointer-events-none"
              />
            ) : imageDataUrl ? (
              <img
                src={imageDataUrl}
                alt={label || 'Symbol'}
                className="w-full h-full object-contain pointer-events-none"
                style={{ opacity }}
              />
            ) : null}
          </div>

          {/* Stationary Outer Reference Square (84x84 centered at 78,78) */}
          <div
            className="absolute border border-dashed border-blue-500/80 pointer-events-none"
            style={{
              left: STAGE_CENTER - OUTER_SIZE / 2,
              top: STAGE_CENTER - OUTER_SIZE / 2,
              width: OUTER_SIZE,
              height: OUTER_SIZE,
            }}
          />

          {/* Stationary Inner Reference Square (42x42 centered at 78,78) */}
          <div
            className="absolute border border-cyan-600/85 pointer-events-none"
            style={{
              left: STAGE_CENTER - INNER_SIZE / 2,
              top: STAGE_CENTER - INNER_SIZE / 2,
              width: INNER_SIZE,
              height: INNER_SIZE,
            }}
          />

          {/* Subtle Center Crosshair intersecting at (78, 78) */}
          <div
            className="absolute left-0 right-0 h-px bg-cyan-500/45 pointer-events-none"
            style={{ top: STAGE_CENTER }}
          />
          <div
            className="absolute top-0 bottom-0 w-px bg-cyan-500/45 pointer-events-none"
            style={{ left: STAGE_CENTER }}
          />
          <div
            className="absolute w-1.5 h-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-cyan-600/85 pointer-events-none"
            style={{ left: STAGE_CENTER, top: STAGE_CENTER }}
          />
        </div>
      </div>
    </div>
  );
};

export const SignatureStampsModal: React.FC<SignatureStampsModalProps> = ({
  scope,
  stamps,
  activeStampId,
  onChangeStamps,
  onSelectAndArmStamp,
  onClose,
}) => {
  const [mode, setMode] = useState<ModalMode>('list');
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const scopedItems = useMemo(
    () =>
      stamps.filter((s) =>
        scope === 'signature' ? s.kind === 'signature-image' : s.kind !== 'signature-image'
      ),
    [stamps, scope]
  );

  // Edit Item State
  const [editingStamp, setEditingStamp] = useState<PredefinedStamp | null>(null);

  // Add Stamp State (Tabbed: Symbols default, Text second)
  const [addStampTab, setAddStampTab] = useState<'symbols' | 'text'>('symbols');
  const [symSearch, setSymSearch] = useState('');
  const [symCategory, setSymCategory] = useState<'all' | StampSymbolCategory>('all');
  const [selectedSymbolId, setSelectedSymbolId] = useState<string>(STAMP_SYMBOLS[0]?.id || 'sym-check');
  const [symLabel, setSymLabel] = useState<string>(STAMP_SYMBOLS[0]?.name || 'Checkmark');
  const [symLabelTouched, setSymLabelTouched] = useState(false);
  const [symColor, setSymColor] = useState('#0F172A');
  const [symOpacity, setSymOpacity] = useState(1);
  const [symAutoShrink, setSymAutoShrink] = useState(true);
  const [symAutoExpand, setSymAutoExpand] = useState(false);

  const [newStampLabel, setNewStampLabel] = useState('Approved Stamp');
  const [newStampText, setNewStampText] = useState('APPROVED');
  const [newStampBorderColor, setNewStampBorderColor] = useState('#16A34A');
  const [newStampFillColor, setNewStampFillColor] = useState('#FFFFFF');
  const [newStampTextColor, setNewStampTextColor] = useState('#16A34A');
  const [newStampBorderOpacity, setNewStampBorderOpacity] = useState(1);
  const [newStampFillOpacity, setNewStampFillOpacity] = useState(1);
  const [newStampTextOpacity, setNewStampTextOpacity] = useState(1);
  const [newStampAutoShrink, setNewStampAutoShrink] = useState(false);
  const [newStampAutoExpand, setNewStampAutoExpand] = useState(false);
  const [newStampSnapWritingLine, setNewStampSnapWritingLine] = useState<boolean>(true);
  const [newStampSnapBorders, setNewStampSnapBorders] = useState<boolean>(true);
  const [newStampBorderSnapAlign, setNewStampBorderSnapAlign] = useState<'center' | 'outer-edge'>('center');
  const [newStampCenterX, setNewStampCenterX] = useState<number>(0.5);
  const [newStampWritingY, setNewStampWritingY] = useState<number>(1.0);
  const [newStampCellCenterX, setNewStampCellCenterX] = useState<number>(0.5);
  const [newStampCellCenterY, setNewStampCellCenterY] = useState<number>(0.5);
  const [newStampSnapTouched, setNewStampSnapTouched] = useState<boolean>(false);
  const addStampStageRef = useRef<HTMLDivElement | null>(null);
  const addStampSnapDragRef = useRef<boolean>(false);
  const editStampStageRef = useRef<HTMLDivElement | null>(null);
  const editStampSnapDragRef = useRef<boolean>(false);

  // Draw Signature State
  const drawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef(false);
  const [hasDrawnInk, setHasDrawnInk] = useState(false);
  const [drawInkColor, setDrawInkColor] = useState('#0F172A');
  const [drawStrokeWidth, setDrawStrokeWidth] = useState(3);
  const [drawName, setDrawName] = useState('My Signature');

  // Type Signature State
  const [typedName, setTypedName] = useState('Alex Mercer');
  const [typedFontId, setTypedFontId] = useState<string>(SIGNATURE_FONTS[0].id);
  const [typedInkColor, setTypedInkColor] = useState('#0F172A');

  // Picture Import & Background Cleanup State
  const picInputRef = useRef<HTMLInputElement | null>(null);
  const [picFileName, setPicFileName] = useState<string>('');
  const [picError, setPicError] = useState<string | null>(null);
  const [picDragOver, setPicDragOver] = useState(false);
  const [picSensitivity, setPicSensitivity] = useState<number>(50);
  const [picInverted, setPicInverted] = useState<boolean>(false);
  const [picBgMode, setPicBgMode] = useState<PreviewBgMode>('lime');
  const [picCustomBgColor, setPicCustomBgColor] = useState<string>('#4ADE80');
  const [picDetectedBg, setPicDetectedBg] = useState<RgbaColor>({ r: 255, g: 255, b: 255 });
  const [picIsDarkBg, setPicIsDarkBg] = useState(false);
  const [picPreviewUrl, setPicPreviewUrl] = useState<string | null>(null);
  const [picPreviewSize, setPicPreviewSize] = useState<{ w: number; h: number }>({ w: 1, h: 1 });
  const [picHdOverlay, setPicHdOverlay] = useState<{
    dataUrl: string;
    normRect: NormalizedCropBox;
  } | null>(null);
  const [picScrollTick, setPicScrollTick] = useState(0);
  const [picPanning, setPicPanning] = useState(false);
  const [picCrop, setPicCrop] = useState<NormalizedCropBox>({
    left: 0,
    top: 0,
    right: 1,
    bottom: 1,
  });
  const [picAutoCrop, setPicAutoCrop] = useState<NormalizedCropBox>({
    left: 0,
    top: 0,
    right: 1,
    bottom: 1,
  });
  const [picUserAdjustedCrop, setPicUserAdjustedCrop] = useState(false);
  const [picPreviewFullscreen, setPicPreviewFullscreen] = useState(false);
  const [picCustomZoom, setPicCustomZoom] = useState<number | null>(null);
  const [picViewportSize, setPicViewportSize] = useState<{ w: number; h: number }>({
    w: 560,
    h: 240,
  });
  const [frozenPicView, setFrozenPicView] = useState<{
    scale: number;
    centerX: number;
    centerY: number;
  } | null>(null);
  const fullImgRef = useRef<HTMLImageElement | null>(null);
  const workingCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const picViewportRef = useRef<HTMLDivElement | null>(null);
  const picStageRef = useRef<HTMLDivElement | null>(null);
  const picZoomRef = useRef<number>(1);
  const pendingPicZoomAnchorRef = useRef<{
    relX: number;
    relY: number;
    mouseXInVp: number;
    mouseYInVp: number;
  } | null>(null);
  const pendingCenterCropRef = useRef(false);
  const picPanRef = useRef<{
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);
  const cropDragRef = useRef<{
    edge: 'left' | 'right' | 'top' | 'bottom' | 'nw' | 'ne' | 'sw' | 'se';
    startX: number;
    startY: number;
    origCrop: NormalizedCropBox;
  } | null>(null);

  // Edit dimensions link state
  const [dimensionsLinked, setDimensionsLinked] = useState<boolean>(true);

  // Calibration Step 2 State
  const [calDraft, setCalDraft] = useState<CalibrationDraft | null>(null);
  const [lockCenter, setLockCenter] = useState<boolean>(true);
  const [lockWritingLine, setLockWritingLine] = useState<boolean>(false);
  const [calZoom, setCalZoom] = useState<number>(1);
  const [calNudgeStepPx, setCalNudgeStepPx] = useState<number>(() => loadCalNudgeStepPx(2));
  const calViewportRef = useRef<HTMLDivElement | null>(null);
  const calStageRef = useRef<HTMLDivElement | null>(null);
  const calZoomRef = useRef<number>(1);
  const pendingCalZoomAnchorRef = useRef<{
    relX: number;
    relY: number;
    mouseXInVp: number;
    mouseYInVp: number;
  } | null>(null);
  const calPanRef = useRef<{
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);
  const calDragRef = useRef<{
    startX: number;
    startY: number;
    origCenterX: number;
    origWritingY: number;
    boxW: number;
    boxH: number;
  } | null>(null);

  const moveItem = (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= scopedItems.length || fromIdx === toIdx) return;
    const scopedIndices: number[] = [];
    stamps.forEach((s, i) => {
      if (scope === 'signature' ? s.kind === 'signature-image' : s.kind !== 'signature-image') {
        scopedIndices.push(i);
      }
    });
    const reorderedScoped = [...scopedItems];
    const [moved] = reorderedScoped.splice(fromIdx, 1);
    reorderedScoped.splice(toIdx, 0, moved);
    const next = [...stamps];
    scopedIndices.forEach((origIdx, pos) => {
      next[origIdx] = reorderedScoped[pos];
    });
    onChangeStamps(next);
  };

  const toggleVisible = (id: string) => {
    onChangeStamps(
      stamps.map((s) => (s.id === id ? { ...s, visible: s.visible === false } : s))
    );
  };

  const deleteStamp = (id: string) => {
    onChangeStamps(stamps.filter((s) => s.id !== id));
  };

  // =========================================================================
  // DRAW SIGNATURE PAD HANDLERS
  // =========================================================================
  const clearDrawPad = useCallback(() => {
    const c = drawCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    ctx?.clearRect(0, 0, c.width, c.height);
    setHasDrawnInk(false);
  }, []);

  const getPadPos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = drawCanvasRef.current;
    if (!c) return { x: 0, y: 0 };
    const rect = c.getBoundingClientRect();
    const scaleX = c.width / Math.max(1, rect.width);
    const scaleY = c.height / Math.max(1, rect.height);
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const handleDrawDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = drawCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const { x, y } = getPadPos(e);
    isDrawingRef.current = true;
    setHasDrawnInk(true);
    ctx.strokeStyle = drawInkColor;
    ctx.lineWidth = drawStrokeWidth * 2; // 2x retina pad
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 0.01, y + 0.01);
    ctx.stroke();
  };

  const handleDrawMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    const c = drawCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const { x, y } = getPadPos(e);
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const handleDrawUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const proceedFromDraw = () => {
    const c = drawCanvasRef.current;
    if (!c || !hasDrawnInk) return;
    const trimmed = trimTransparentCanvas(c, 8);
    const defaultW = 150;
    const defaultH = Math.max(4, Math.round(defaultW * (trimmed.height / Math.max(1, trimmed.width)) * 10) / 10);
    setCalDraft({
      editingId: null,
      label: drawName.trim() || 'Drawn Signature',
      imageDataUrl: trimmed.dataUrl,
      naturalWidth: trimmed.width,
      naturalHeight: trimmed.height,
      writingLineOffsetY: 0.85,
      centerOffsetX: 0.5,
      autoShrink: true,
      autoExpand: false,
      defaultWidthPt: defaultW,
      defaultHeightPt: defaultH,
      backMode: 'sig-draw',
    });
    setLockCenter(true);
    setLockWritingLine(false);
    setMode('sig-calibrate');
  };

  // =========================================================================
  // TYPE SIGNATURE HANDLERS
  // =========================================================================
  const proceedFromType = async () => {
    const text = typedName.trim() || 'Signature';
    const fontMeta = SIGNATURE_FONTS.find((f) => f.id === typedFontId) || SIGNATURE_FONTS[0];
    try {
      await document.fonts.ready;
    } catch {
      // ignore
    }
    const off = document.createElement('canvas');
    off.width = 1400;
    off.height = 360;
    const ctx = off.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, off.width, off.height);
      ctx.fillStyle = typedInkColor;
      ctx.font = `128px ${fontMeta.cssFamily}`;
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 48, 180);
    }
    const trimmed = trimTransparentCanvas(off, 10);
    const defaultW = 156;
    const defaultH = Math.max(
      4,
      Math.round(defaultW * (trimmed.height / Math.max(1, trimmed.width)) * 10) / 10
    );
    setCalDraft({
      editingId: null,
      label: text,
      imageDataUrl: trimmed.dataUrl,
      naturalWidth: trimmed.width,
      naturalHeight: trimmed.height,
      writingLineOffsetY: 0.82,
      centerOffsetX: 0.5,
      autoShrink: true,
      autoExpand: false,
      defaultWidthPt: defaultW,
      defaultHeightPt: defaultH,
      backMode: 'sig-type',
    });
    setLockCenter(true);
    setLockWritingLine(false);
    setMode('sig-calibrate');
  };

  // =========================================================================
  // PICTURE IMPORT & CLEANUP HANDLERS (Steps A, B, C)
  // =========================================================================
  const runPictureCleanupPreview = useCallback(
    (sens: number, inv: boolean, resetUserCrop = false) => {
      const working = workingCanvasRef.current;
      if (!working) return;
      const res = applySignatureBackgroundCleanup({
        sourceCanvas: working,
        sensitivity: sens,
        invertedMode: inv,
      });
      setPicDetectedBg(res.bgColor);
      setPicIsDarkBg(res.isDarkBackground);
      setPicPreviewUrl(res.previewCanvas.toDataURL('image/png'));
      setPicPreviewSize({ w: res.previewCanvas.width, h: res.previewCanvas.height });
      setPicAutoCrop(res.autoCrop);
      if (resetUserCrop || !picUserAdjustedCrop) {
        setPicCrop(res.autoCrop);
      }
    },
    [picUserAdjustedCrop]
  );

  const handleImportPictureFile = async (file: File) => {
    setPicError(null);
    if (!file.type.startsWith('image/')) {
      setPicError('Please select a valid image file (PNG, JPG, WebP, etc.).');
      return;
    }
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read image file.'));
        reader.readAsDataURL(file);
      });
      const img = await loadImageElement(dataUrl);
      fullImgRef.current = img;
      // Higher-resolution base working canvas (1800px) + progressive HD visible-region overlay up to native res
      const working = createScaledCanvas(img, 1800);
      workingCanvasRef.current = working;
      const baseName = file.name.replace(/\.[^/.]+$/, '').trim();
      setPicFileName(baseName || 'Imported Signature');
      setPicSensitivity(50);
      setPicInverted(false);
      setPicBgMode('lime');
      setPicCustomZoom(null);
      setPicHdOverlay(null);
      setPicPreviewFullscreen(false);
      setPicUserAdjustedCrop(false);
      pendingCenterCropRef.current = true;

      const res = applySignatureBackgroundCleanup({
        sourceCanvas: working,
        sensitivity: 50,
        invertedMode: false,
      });
      setPicDetectedBg(res.bgColor);
      setPicIsDarkBg(res.isDarkBackground);
      setPicPreviewUrl(res.previewCanvas.toDataURL('image/png'));
      setPicPreviewSize({ w: res.previewCanvas.width, h: res.previewCanvas.height });
      setPicAutoCrop(res.autoCrop);
      setPicCrop(res.autoCrop);
    } catch (err) {
      setPicError(err instanceof Error ? err.message : 'Unable to process image.');
    }
  };

  useEffect(() => {
    if (mode === 'sig-picture' && workingCanvasRef.current) {
      setPicHdOverlay(null);
      runPictureCleanupPreview(picSensitivity, picInverted, false);
    }
  }, [mode, picSensitivity, picInverted, runPictureCleanupPreview]);

  useEffect(() => {
    if (mode !== 'sig-picture' || !picPreviewUrl) return;
    const el = picViewportRef.current;
    if (!el) return;
    const updateSize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 20 && h > 20) {
        setPicViewportSize({ w, h });
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    window.addEventListener('resize', updateSize);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', updateSize);
    };
  }, [mode, picPreviewUrl, picPreviewFullscreen]);

  useEffect(() => {
    if (!picPreviewFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setPicPreviewFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picPreviewFullscreen]);

  const picPreviewTransform = useMemo(() => {
    const vpW = Math.max(120, picViewportSize.w);
    const vpH = Math.max(120, picViewportSize.h);
    const fitRatio = Math.min(
      (vpW - 24) / Math.max(1, picPreviewSize.w),
      (vpH - 24) / Math.max(1, picPreviewSize.h)
    );
    const baseW = Math.max(40, picPreviewSize.w * fitRatio);
    const baseH = Math.max(40, picPreviewSize.h * fitRatio);
    const cropFracW = Math.max(0.04, picCrop.right - picCrop.left);
    const cropFracH = Math.max(0.04, picCrop.bottom - picCrop.top);
    const autoScale = Math.max(
      0.5,
      Math.min(12, Math.min((vpW - 38) / (baseW * cropFracW), (vpH - 38) / (baseH * cropFracH)))
    );
    const activeScale = frozenPicView
      ? frozenPicView.scale
      : picCustomZoom !== null
      ? picCustomZoom
      : autoScale;

    const stageW = baseW * activeScale;
    const stageH = baseH * activeScale;
    return {
      autoScale,
      activeScale,
      stageW,
      stageH,
    };
  }, [picViewportSize, picPreviewSize, picCrop, picCustomZoom, frozenPicView]);

  useEffect(() => {
    picZoomRef.current = picPreviewTransform.activeScale;
  }, [picPreviewTransform.activeScale]);

  // Smooth Ctrl+Scroll cursor-anchored zoom for Picture Cleanup Preview (identical logic to main PDF viewport)
  useEffect(() => {
    if (mode !== 'sig-picture' || !picPreviewUrl) return;
    const vp = picViewportRef.current;
    if (!vp) return;

    const handleWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      e.stopPropagation();

      const oldScale = picZoomRef.current;
      const factor = Math.max(0.75, Math.min(1.35, Math.exp(-e.deltaY * 0.0022)));
      const nextScale = Math.max(0.25, Math.min(20, Math.round(oldScale * factor * 1000) / 1000));
      if (Math.abs(nextScale - oldScale) < 0.0001) return;

      const vpRect = vp.getBoundingClientRect();
      const stageEl = picStageRef.current;
      const mouseXInVp = e.clientX - vpRect.left;
      const mouseYInVp = e.clientY - vpRect.top;

      if (stageEl) {
        const sRect = stageEl.getBoundingClientRect();
        pendingPicZoomAnchorRef.current = {
          relX: (e.clientX - sRect.left) / Math.max(1, sRect.width),
          relY: (e.clientY - sRect.top) / Math.max(1, sRect.height),
          mouseXInVp,
          mouseYInVp,
        };
      }

      picZoomRef.current = nextScale;
      setPicCustomZoom(nextScale);
    };

    vp.addEventListener('wheel', handleWheel, { passive: false });
    return () => vp.removeEventListener('wheel', handleWheel);
  }, [mode, picPreviewUrl, picPreviewFullscreen]);

  // Synchronize scroll offset after Picture Cleanup zoom or Auto-Crop reset
  useLayoutEffect(() => {
    const vp = picViewportRef.current;
    const stageEl = picStageRef.current;
    if (!vp || !stageEl) return;

    if (pendingPicZoomAnchorRef.current) {
      const anchor = pendingPicZoomAnchorRef.current;
      pendingPicZoomAnchorRef.current = null;
      const vpRect = vp.getBoundingClientRect();
      const sRect = stageEl.getBoundingClientRect();
      const currClientX = sRect.left + anchor.relX * sRect.width;
      const currClientY = sRect.top + anchor.relY * sRect.height;
      const targetClientX = vpRect.left + anchor.mouseXInVp;
      const targetClientY = vpRect.top + anchor.mouseYInVp;
      vp.scrollLeft = vp.scrollLeft + (currClientX - targetClientX);
      vp.scrollTop = vp.scrollTop + (currClientY - targetClientY);
      setPicScrollTick((t) => t + 1);
      return;
    }

    if (pendingCenterCropRef.current) {
      pendingCenterCropRef.current = false;
      const vpRect = vp.getBoundingClientRect();
      const sRect = stageEl.getBoundingClientRect();
      const cropCenterX = (picCrop.left + picCrop.right) / 2;
      const cropCenterY = (picCrop.top + picCrop.bottom) / 2;
      const currClientX = sRect.left + cropCenterX * sRect.width;
      const currClientY = sRect.top + cropCenterY * sRect.height;
      const targetClientX = vpRect.left + vp.clientWidth / 2;
      const targetClientY = vpRect.top + vp.clientHeight / 2;
      vp.scrollLeft = vp.scrollLeft + (currClientX - targetClientX);
      vp.scrollTop = vp.scrollTop + (currClientY - targetClientY);
      setPicScrollTick((t) => t + 1);
    }
  }, [picPreviewTransform.stageW, picPreviewTransform.stageH, picCrop]);

  // Progressive visible-region HD enhancement up to native image resolution when zoomed in
  useEffect(() => {
    if (mode !== 'sig-picture' || !picPreviewUrl) return;
    const fullImg = fullImgRef.current;
    const vp = picViewportRef.current;
    const stageEl = picStageRef.current;
    if (!fullImg || !vp || !stageEl) return;

    const natW = fullImg.naturalWidth || fullImg.width;
    const natH = fullImg.naturalHeight || fullImg.height;
    if (natW <= picPreviewSize.w && natH <= picPreviewSize.h) {
      // Base preview already matches full native resolution
      setPicHdOverlay(null);
      return;
    }

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const neededStagePx = picPreviewTransform.stageW * dpr;
    if (neededStagePx <= picPreviewSize.w * 1.05) {
      setPicHdOverlay(null);
      return;
    }

    const timer = window.setTimeout(() => {
      const vpRect = vp.getBoundingClientRect();
      const sRect = stageEl.getBoundingClientRect();
      if (sRect.width <= 0 || sRect.height <= 0) return;

      // Normalized visible region (+8% margin around viewport)
      const visLeftRaw = (vpRect.left - sRect.left) / sRect.width;
      const visRightRaw = (vpRect.right - sRect.left) / sRect.width;
      const visTopRaw = (vpRect.top - sRect.top) / sRect.height;
      const visBottomRaw = (vpRect.bottom - sRect.top) / sRect.height;

      const marginX = Math.max(0.04, (visRightRaw - visLeftRaw) * 0.12);
      const marginY = Math.max(0.04, (visBottomRaw - visTopRaw) * 0.12);
      const normRect: NormalizedCropBox = {
        left: Math.max(0, Math.min(1, visLeftRaw - marginX)),
        top: Math.max(0, Math.min(1, visTopRaw - marginY)),
        right: Math.max(0, Math.min(1, visRightRaw + marginX)),
        bottom: Math.max(0, Math.min(1, visBottomRaw + marginY)),
      };
      if (normRect.right - normRect.left < 0.005 || normRect.bottom - normRect.top < 0.005) return;

      // Cap single rendered tile buffer nicely for smooth zero-lag interactivity while reaching full native pixel density
      const desiredW = Math.min(1600, Math.max(64, Math.ceil((normRect.right - normRect.left) * sRect.width * dpr)));
      const desiredH = Math.min(1600, Math.max(64, Math.ceil((normRect.bottom - normRect.top) * sRect.height * dpr)));

      const hdCanvas = renderCleanedImageRegion({
        fullImage: fullImg,
        normRect,
        targetWidthPx: desiredW,
        targetHeightPx: desiredH,
        sensitivity: picSensitivity,
        invertedMode: picInverted,
        overrideBgColor: picDetectedBg,
      });

      setPicHdOverlay({
        dataUrl: hdCanvas.toDataURL('image/png'),
        normRect,
      });
    }, 75);

    return () => window.clearTimeout(timer);
  }, [
    mode,
    picPreviewUrl,
    picPreviewSize.w,
    picPreviewSize.h,
    picPreviewTransform.stageW,
    picPreviewTransform.stageH,
    picScrollTick,
    picSensitivity,
    picInverted,
    picDetectedBg,
    picPreviewFullscreen,
  ]);

  const handlePicViewportPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    const vp = picViewportRef.current;
    if (!vp) return;
    e.preventDefault();
    vp.setPointerCapture(e.pointerId);
    setPicPanning(true);
    picPanRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: vp.scrollLeft,
      scrollTop: vp.scrollTop,
    };
  };

  const handlePicViewportPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (cropDragRef.current) {
      handleCropStageMove(e);
      return;
    }
    const pan = picPanRef.current;
    const vp = picViewportRef.current;
    if (!pan || !vp) return;
    vp.scrollLeft = pan.scrollLeft - (e.clientX - pan.startX);
    vp.scrollTop = pan.scrollTop - (e.clientY - pan.startY);
  };

  const handlePicViewportPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (cropDragRef.current) {
      handleCropStageUp();
    }
    if (picPanRef.current) {
      picPanRef.current = null;
      setPicPanning(false);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const handleCropHandleDown = (
    edge: 'left' | 'right' | 'top' | 'bottom' | 'nw' | 'ne' | 'sw' | 'se',
    e: React.PointerEvent
  ) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setFrozenPicView({
      scale: picPreviewTransform.activeScale,
      centerX: 0.5,
      centerY: 0.5,
    });
    cropDragRef.current = {
      edge,
      startX: e.clientX,
      startY: e.clientY,
      origCrop: { ...picCrop },
    };
  };

  const handleCropStageMove = (e: React.PointerEvent) => {
    const d = cropDragRef.current;
    const stage = picStageRef.current;
    if (!d || !stage) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dx = (e.clientX - d.startX) / rect.width;
    const dy = (e.clientY - d.startY) / rect.height;
    const minSpan = 0.04;
    const next = { ...d.origCrop };
    if (d.edge === 'left' || d.edge === 'nw' || d.edge === 'sw') {
      next.left = Math.max(0, Math.min(next.right - minSpan, d.origCrop.left + dx));
    }
    if (d.edge === 'right' || d.edge === 'ne' || d.edge === 'se') {
      next.right = Math.min(1, Math.max(next.left + minSpan, d.origCrop.right + dx));
    }
    if (d.edge === 'top' || d.edge === 'nw' || d.edge === 'ne') {
      next.top = Math.max(0, Math.min(next.bottom - minSpan, d.origCrop.top + dy));
    }
    if (d.edge === 'bottom' || d.edge === 'sw' || d.edge === 'se') {
      next.bottom = Math.min(1, Math.max(next.top + minSpan, d.origCrop.bottom + dy));
    }
    setPicUserAdjustedCrop(true);
    setPicCrop(next);
  };

  const handleCropStageUp = () => {
    cropDragRef.current = null;
    setFrozenPicView(null);
  };

  const proceedFromPicture = () => {
    const fullImg = fullImgRef.current;
    if (!fullImg) return;
    setPicPreviewFullscreen(false);
    // Apply final cleanup at native resolution (capped safely at 3600px if oversized) using detected modal background
    const exportSource = createScaledCanvas(fullImg, 3600);
    const cleaned = applySignatureBackgroundCleanup({
      sourceCanvas: exportSource,
      sensitivity: picSensitivity,
      invertedMode: picInverted,
      overrideBgColor: picDetectedBg,
    });
    const croppedDataUrl = exportCroppedSignatureDataUrl(cleaned.previewCanvas, picCrop);
    const cw = Math.max(1, Math.round((picCrop.right - picCrop.left) * cleaned.previewCanvas.width));
    const ch = Math.max(1, Math.round((picCrop.bottom - picCrop.top) * cleaned.previewCanvas.height));
    const defaultW = 155;
    const defaultH = Math.max(4, Math.round(defaultW * (ch / Math.max(1, cw)) * 10) / 10);

    setCalDraft({
      editingId: null,
      label: picFileName || 'Photo Signature',
      imageDataUrl: croppedDataUrl,
      naturalWidth: cw,
      naturalHeight: ch,
      writingLineOffsetY: 0.85,
      centerOffsetX: 0.5,
      autoShrink: true,
      autoExpand: false,
      defaultWidthPt: defaultW,
      defaultHeightPt: defaultH,
      backMode: 'sig-picture',
    });
    setLockCenter(true);
    setLockWritingLine(false);
    setCalZoom(1);
    setMode('sig-calibrate');
  };

  // =========================================================================
  // CALIBRATION STAGE (Step 2)
  // =========================================================================
  const STAGE_W = 460;
  const STAGE_H = 210;
  const STAGE_CENTER_X = STAGE_W / 2;
  const STAGE_LINE_TOP_Y = 146; // Top of the 2pt horizontal writing line

  const getCalibrationSigBox = useCallback(
    (draft: CalibrationDraft) => {
      const maxDisplayW = 300;
      const maxDisplayH = 120;
      const ratio = draft.naturalWidth / Math.max(1, draft.naturalHeight);
      let w = maxDisplayW;
      let h = w / Math.max(0.05, ratio);
      if (h > maxDisplayH) {
        h = maxDisplayH;
        w = h * ratio;
      }
      if (w < 36) {
        const up = 36 / Math.max(1, w);
        w = 36;
        h = h * up;
      }
      const left = STAGE_CENTER_X - draft.centerOffsetX * w;
      const top = STAGE_LINE_TOP_Y - draft.writingLineOffsetY * h;
      return { left, top, width: w, height: h };
    },
    []
  );

  const handleCalPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!calDraft) return;
    if (e.button === 1 || (lockCenter && lockWritingLine)) {
      const vp = calViewportRef.current;
      if (!vp) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      calPanRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        scrollLeft: vp.scrollLeft,
        scrollTop: vp.scrollTop,
      };
      return;
    }
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const box = getCalibrationSigBox(calDraft);
    calDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origCenterX: calDraft.centerOffsetX,
      origWritingY: calDraft.writingLineOffsetY,
      boxW: box.width,
      boxH: box.height,
    };
  };

  const handleCalPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pan = calPanRef.current;
    if (pan && calViewportRef.current) {
      calViewportRef.current.scrollLeft = pan.scrollLeft - (e.clientX - pan.startX);
      calViewportRef.current.scrollTop = pan.scrollTop - (e.clientY - pan.startY);
      return;
    }
    const d = calDragRef.current;
    if (!d || !calDraft) return;
    const z = Math.max(0.25, calZoomRef.current);
    const dx = (e.clientX - d.startX) / z;
    const dy = (e.clientY - d.startY) / z;
    // Moving signature right by dx decreases centerOffsetX (vertical line sits further left in box)
    const nextCenterX = lockCenter
      ? d.origCenterX
      : Math.max(0.05, Math.min(0.95, d.origCenterX - dx / Math.max(1, d.boxW)));
    // Moving signature down by dy decreases writingLineOffsetY (horizontal line sits higher in box)
    const nextWritingY = lockWritingLine
      ? d.origWritingY
      : Math.max(0.05, Math.min(1.2, d.origWritingY - dy / Math.max(1, d.boxH)));
    setCalDraft((prev) =>
      prev
        ? {
            ...prev,
            centerOffsetX: nextCenterX,
            writingLineOffsetY: nextWritingY,
          }
        : null
    );
  };

  const handleCalPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (calDragRef.current || calPanRef.current) {
      calDragRef.current = null;
      calPanRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  useEffect(() => {
    calZoomRef.current = calZoom;
  }, [calZoom]);

  // Smooth Ctrl+Scroll cursor-anchored zoom for Calibration viewport
  useEffect(() => {
    if (mode !== 'sig-calibrate' || !calDraft) return;
    const vp = calViewportRef.current;
    if (!vp) return;

    const handleWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      e.stopPropagation();

      const oldScale = calZoomRef.current;
      const factor = Math.max(0.75, Math.min(1.35, Math.exp(-e.deltaY * 0.0022)));
      const nextScale = Math.max(0.5, Math.min(8, Math.round(oldScale * factor * 1000) / 1000));
      if (Math.abs(nextScale - oldScale) < 0.0001) return;

      const vpRect = vp.getBoundingClientRect();
      const stageEl = calStageRef.current;
      if (stageEl) {
        const sRect = stageEl.getBoundingClientRect();
        pendingCalZoomAnchorRef.current = {
          relX: (e.clientX - sRect.left) / Math.max(1, sRect.width),
          relY: (e.clientY - sRect.top) / Math.max(1, sRect.height),
          mouseXInVp: e.clientX - vpRect.left,
          mouseYInVp: e.clientY - vpRect.top,
        };
      }
      calZoomRef.current = nextScale;
      setCalZoom(nextScale);
    };

    vp.addEventListener('wheel', handleWheel, { passive: false });
    return () => vp.removeEventListener('wheel', handleWheel);
  }, [mode, calDraft]);

  useLayoutEffect(() => {
    const anchor = pendingCalZoomAnchorRef.current;
    const vp = calViewportRef.current;
    const stageEl = calStageRef.current;
    if (!anchor || !vp || !stageEl) return;
    pendingCalZoomAnchorRef.current = null;
    const vpRect = vp.getBoundingClientRect();
    const sRect = stageEl.getBoundingClientRect();
    const currClientX = sRect.left + anchor.relX * sRect.width;
    const currClientY = sRect.top + anchor.relY * sRect.height;
    const targetClientX = vpRect.left + anchor.mouseXInVp;
    const targetClientY = vpRect.top + anchor.mouseYInVp;
    vp.scrollLeft = vp.scrollLeft + (currClientX - targetClientX);
    vp.scrollTop = vp.scrollTop + (currClientY - targetClientY);
  }, [calZoom]);

  // Arrow-key nudging during Calibration (respecting axis locks + configurable step)
  useEffect(() => {
    if (mode !== 'sig-calibrate') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || targetEl?.isContentEditable) {
        return;
      }
      if (
        e.key !== 'ArrowLeft' &&
        e.key !== 'ArrowRight' &&
        e.key !== 'ArrowUp' &&
        e.key !== 'ArrowDown'
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();

      const step = e.shiftKey ? calNudgeStepPx * 5 : calNudgeStepPx;
      const dirX = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      const dirY = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;

      setCalDraft((prev) => {
        if (!prev) return null;
        const box = getCalibrationSigBox(prev);
        const nextCenterX =
          lockCenter || dirX === 0
            ? prev.centerOffsetX
            : Math.max(0.05, Math.min(0.95, prev.centerOffsetX - (dirX * step) / Math.max(1, box.width)));
        const nextWritingY =
          lockWritingLine || dirY === 0
            ? prev.writingLineOffsetY
            : Math.max(0.05, Math.min(1.2, prev.writingLineOffsetY - (dirY * step) / Math.max(1, box.height)));
        return {
          ...prev,
          centerOffsetX: nextCenterX,
          writingLineOffsetY: nextWritingY,
        };
      });
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [mode, calNudgeStepPx, lockCenter, lockWritingLine, getCalibrationSigBox]);

  const handleSaveCalibratedSignature = () => {
    if (!calDraft) return;
    const cleanLabel = calDraft.label.trim() || 'Signature';
    if (calDraft.editingId) {
      const updated = stamps.map((s) =>
        s.id === calDraft.editingId
          ? {
              ...s,
              label: cleanLabel,
              imageDataUrl: calDraft.imageDataUrl,
              writingLineOffsetY: calDraft.writingLineOffsetY,
              centerOffsetX: calDraft.centerOffsetX,
              autoShrink: calDraft.autoShrink,
              autoExpand: calDraft.autoExpand,
              defaultWidthPt: calDraft.defaultWidthPt,
              defaultHeightPt: calDraft.defaultHeightPt,
            }
          : s
      );
      onChangeStamps(updated);
      const saved = updated.find((s) => s.id === calDraft.editingId);
      if (saved) {
        setEditingStamp(saved);
      }
      setCalDraft(null);
      setMode('list');
      return;
    }

    const newSig: PredefinedStamp = {
      id: `sig-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      label: cleanLabel,
      kind: 'signature-image',
      imageDataUrl: calDraft.imageDataUrl,
      visible: true,
      defaultWidthPt: calDraft.defaultWidthPt,
      defaultHeightPt: calDraft.defaultHeightPt,
      writingLineOffsetY: calDraft.writingLineOffsetY,
      centerOffsetX: calDraft.centerOffsetX,
      autoShrink: calDraft.autoShrink,
      autoExpand: calDraft.autoExpand,
    };
    onChangeStamps([newSig, ...stamps]);
    onSelectAndArmStamp(newSig);
    onClose();
  };

  const openEditCalibration = async (stamp: PredefinedStamp) => {
    if (!stamp.imageDataUrl) return;
    try {
      const img = await loadImageElement(stamp.imageDataUrl);
      const nw = img.naturalWidth || 300;
      const nh = img.naturalHeight || 108;
      setCalDraft({
        editingId: stamp.id,
        label: stamp.label,
        imageDataUrl: stamp.imageDataUrl,
        naturalWidth: nw,
        naturalHeight: nh,
        writingLineOffsetY: stamp.writingLineOffsetY ?? 0.85,
        centerOffsetX: stamp.centerOffsetX ?? 0.5,
        autoShrink: stamp.autoShrink ?? true,
        autoExpand: stamp.autoExpand ?? false,
        defaultWidthPt: stamp.defaultWidthPt ?? 150,
        defaultHeightPt: stamp.defaultHeightPt ?? Math.round(150 * (nh / Math.max(1, nw)) * 10) / 10,
        backMode: 'edit-item',
      });
      setLockCenter(true);
      setLockWritingLine(false);
      setMode('sig-calibrate');
    } catch {
      // ignore
    }
  };

  const filteredSymbols = useMemo(
    () => searchStampSymbols(symSearch, symCategory),
    [symSearch, symCategory]
  );

  const activeSymbolDef = useMemo(
    () => getStampSymbolById(selectedSymbolId) || STAMP_SYMBOLS[0],
    [selectedSymbolId]
  );

  const getDefaultAddStampSnap = (tab: 'symbols' | 'text') =>
    tab === 'symbols'
      ? { centerX: 0.5, writingY: 1.0 } // Bottom edge of icon, horizontally centered
      : { centerX: 0.5, writingY: 0.68 }; // Font baseline inside bordered text stamp, horizontally centered

  const handleOpenAddStamp = () => {
    setAddStampTab('symbols');
    setSymSearch('');
    setSymCategory('all');
    const firstSym = STAMP_SYMBOLS[0];
    setSelectedSymbolId(firstSym?.id || 'sym-check');
    setSymLabel(firstSym?.name || 'Checkmark');
    setSymLabelTouched(false);
    setSymColor('#0F172A');
    setSymOpacity(1);
    setNewStampBorderOpacity(1);
    setNewStampFillOpacity(1);
    setNewStampTextOpacity(1);
    setNewStampSnapWritingLine(true);
    setNewStampSnapBorders(newStampBorderColor !== 'transparent');
    setNewStampBorderSnapAlign('center');
    const defSnap = getDefaultAddStampSnap('symbols');
    setNewStampCenterX(defSnap.centerX);
    setNewStampWritingY(defSnap.writingY);
    setNewStampCellCenterX(0.5);
    setNewStampCellCenterY(0.5);
    setNewStampSnapTouched(false);
    setMode('add-stamp');
  };

  const updateAddStampSnapFromClientPos = (clientX: number, clientY: number) => {
    const stageEl = addStampStageRef.current;
    if (!stageEl) return;
    const rect = stageEl.getBoundingClientRect();
    const rx = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const ry = Math.max(0, Math.min(1.25, (clientY - rect.top) / Math.max(1, rect.height)));
    setNewStampCenterX(Number(rx.toFixed(3)));
    setNewStampWritingY(Number(ry.toFixed(3)));
    setNewStampSnapTouched(true);
  };

  const updateEditStampSnapFromClientPos = (clientX: number, clientY: number) => {
    const stageEl = editStampStageRef.current;
    if (!stageEl) return;
    const rect = stageEl.getBoundingClientRect();
    const rx = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const ry = Math.max(0, Math.min(1.25, (clientY - rect.top) / Math.max(1, rect.height)));
    setEditingStamp((prev) =>
      prev
        ? {
            ...prev,
            centerOffsetX: Number(rx.toFixed(3)),
            writingLineOffsetY: Number(ry.toFixed(3)),
          }
        : prev
    );
  };

  const handleSaveNewStamp = () => {
    if (addStampTab === 'symbols') {
      const chosenSym = getStampSymbolById(selectedSymbolId) || STAMP_SYMBOLS[0];
      const cleanLabel = symLabel.trim() || chosenSym?.name || 'Symbol Stamp';
      const item: PredefinedStamp = {
        id: `symstamp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        label: cleanLabel,
        kind: 'symbol-stamp',
        symbolId: chosenSym.id,
        color: symColor === 'transparent' ? '#0F172A' : symColor,
        borderColor: 'transparent',
        fillColor: 'transparent',
        textColor: symColor === 'transparent' ? '#0F172A' : symColor,
        borderOpacity: 0,
        fillOpacity: 0,
        textOpacity: symOpacity,
        borderWidth: 0,
        visible: true,
        defaultWidthPt: 48,
        defaultHeightPt: 48,
        writingLineOffsetY: newStampWritingY,
        centerOffsetX: newStampCenterX,
        cellCenterOffsetX: newStampCellCenterX,
        cellCenterOffsetY: newStampCellCenterY,
        autoShrink: symAutoShrink,
        autoExpand: symAutoExpand,
      };
      onChangeStamps([...stamps, item]);
      onSelectAndArmStamp(item);
      onClose();
      return;
    }

    const cleanText = newStampText.trim() || 'APPROVED';
    const cleanLabel = newStampLabel.trim() || cleanText;
    const item: PredefinedStamp = {
      id: `stamp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      label: cleanLabel,
      kind: 'text-stamp',
      text: cleanText,
      color: newStampTextColor === 'transparent' ? newStampBorderColor : newStampTextColor,
      borderColor: newStampBorderColor,
      fillColor: newStampFillColor,
      textColor: newStampTextColor,
      borderOpacity: newStampBorderColor === 'transparent' ? 0 : newStampBorderOpacity,
      fillOpacity: newStampFillColor === 'transparent' ? 0 : newStampFillOpacity,
      textOpacity: newStampTextOpacity,
      borderWidth: 2,
      visible: true,
      defaultWidthPt: Math.max(90, Math.min(220, cleanText.length * 10 + 28)),
      defaultHeightPt: 30,
      writingLineOffsetY: newStampWritingY,
      centerOffsetX: newStampCenterX,
      snapWritingLine: newStampSnapWritingLine,
      snapBorders: newStampSnapBorders,
      borderSnapAlign: newStampBorderSnapAlign,
      autoShrink: newStampAutoShrink,
      autoExpand: newStampAutoExpand,
    };
    onChangeStamps([...stamps, item]);
    setMode('list');
  };

  const modalTitle = (() => {
    switch (mode) {
      case 'list':
        return scope === 'signature' ? 'Manage Signatures' : 'Manage Stamps';
      case 'edit-item':
        return `Edit ${
          editingStamp?.kind === 'signature-image'
            ? 'Signature'
            : editingStamp?.kind === 'symbol-stamp'
            ? 'Symbol Stamp'
            : 'Stamp'
        }`;
      case 'add-stamp':
        return 'Add Custom Stamp';
      case 'sig-pick':
        return 'Add Signature';
      case 'sig-draw':
        return 'Draw Signature';
      case 'sig-type':
        return 'Type Signature';
      case 'sig-picture':
        return 'Picture of Signature — Background Cleanup';
      case 'sig-calibrate':
        return 'Calibrate Writing Line & Center Placement';
    }
  })();

  const maxWidthClass =
    mode === 'sig-picture' || mode === 'sig-type' || mode === 'list'
      ? 'max-w-2xl'
      : mode === 'sig-calibrate' || mode === 'add-stamp' || mode === 'edit-item'
      ? 'max-w-xl'
      : 'max-w-lg';

  return (
    <OverlayPortal id="signature-stamps-modal">
      {({ zIndex, bringToFront }) => (
        <div
          onPointerDownCapture={bringToFront}
          style={{ zIndex }}
          className="fixed inset-0 bg-slate-900/45 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
      <div
        className={`w-full ${maxWidthClass} bg-white rounded-lg border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]`}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {scope === 'stamp' && mode === 'list' ? (
              <Stamp className="w-4 h-4 text-blue-600 shrink-0" />
            ) : (
              <PenTool className="w-4 h-4 text-blue-600 shrink-0" />
            )}
            <h3 className="text-sm font-semibold text-slate-900 truncate">{modalTitle}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-200/70 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 overflow-y-auto space-y-3.5">
          {/* =============================================================== */}
          {/* VIEW 1: MANAGEMENT LIST                                         */}
          {/* =============================================================== */}
          {mode === 'list' && (
            <>
              <div className="px-2.5 py-2 rounded-md bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
                <span>
                  Toggle visibility for the ribbon dropdown, drag or use arrows to reorder, edit sizing &amp; line-fit options, or add new items.
                </span>
              </div>

              <div className="max-h-80 overflow-y-auto border border-slate-200 rounded-md divide-y divide-slate-200 bg-white">
                {scopedItems.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-400">
                    {scope === 'signature'
                      ? 'No signatures yet. Click Add Signature below.'
                      : 'No stamps yet. Click Add Stamp below.'}
                  </div>
                ) : (
                  scopedItems.map((item, idx) => {
                    const isVisible = item.visible !== false;
                    const isActive = item.id === activeStampId;
                    const isSig = item.kind === 'signature-image';
                    const isSym = item.kind === 'symbol-stamp';
                    const itemSymDef = item.symbolId ? getStampSymbolById(item.symbolId) : undefined;
                    return (
                      <div
                        key={item.id}
                        draggable
                        onDragStart={() => setDragIdx(idx)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={() => {
                          if (dragIdx !== null) moveItem(dragIdx, idx);
                          setDragIdx(null);
                        }}
                        onDragEnd={() => setDragIdx(null)}
                        className={`p-2.5 flex items-center gap-2.5 transition-colors ${
                          dragIdx === idx
                            ? 'bg-blue-50 opacity-75'
                            : isActive
                            ? 'bg-blue-50/40'
                            : !isVisible
                            ? 'bg-slate-50/80 opacity-65'
                            : 'bg-white'
                        }`}
                      >
                        <span
                          className="cursor-grab active:cursor-grabbing text-slate-400 hover:text-slate-600 p-0.5 shrink-0"
                          title="Drag to reorder"
                        >
                          <GripHorizontal className="w-4 h-4" />
                        </span>

                        {/* Preview Box */}
                        <div className="w-24 h-11 rounded border border-slate-200 bg-white flex items-center justify-center p-1 shrink-0 overflow-hidden">
                          {itemSymDef ? (
                            <StampSymbolSvg
                              symbol={itemSymDef}
                              color={item.textColor || item.color || '#0F172A'}
                              opacity={item.textOpacity ?? 1}
                              className="w-7 h-7 block"
                            />
                          ) : item.imageDataUrl ? (
                            <img
                              src={item.imageDataUrl}
                              alt={item.label}
                              className="max-w-full max-h-full object-contain"
                            />
                          ) : (
                            (() => {
                              const bCol = item.borderColor ?? item.color ?? '#DC2626';
                              const fCol = item.fillColor ?? 'transparent';
                              const tCol = item.textColor ?? item.color ?? '#DC2626';
                              const bOp = item.borderOpacity ?? 1;
                              const fOp = item.fillOpacity ?? 1;
                              const tOp = item.textOpacity ?? 1;
                              return (
                                <span
                                  className="px-1.5 py-0.5 border-2 rounded text-[9px] font-bold tracking-wider truncate max-w-full"
                                  style={{
                                    borderColor: stampColorToRgba(bCol, bOp, '#DC2626'),
                                    borderWidth: bCol === 'transparent' || bOp <= 0 ? 0 : 2,
                                    backgroundColor: stampColorToRgba(fCol, fOp, 'transparent'),
                                    color: stampColorToRgba(tCol, tOp, '#DC2626'),
                                  }}
                                >
                                  {item.text}
                                </span>
                              );
                            })()
                          )}
                        </div>

                        {/* Label & Metadata */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-semibold text-slate-900 truncate">
                              {item.label}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wide shrink-0 ${
                                isSig
                                  ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                                  : isSym
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-slate-100 text-slate-600 border border-slate-200'
                              }`}
                            >
                              {isSig ? 'Signature' : isSym ? 'Symbol' : 'Stamp'}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[10px] text-slate-500 font-mono">
                            <span>
                              {Math.round(item.defaultWidthPt ?? (isSym ? 48 : isSig ? 150 : 120))} ×{' '}
                              {Math.round(item.defaultHeightPt ?? (isSym ? 48 : isSig ? 54 : 30))} pt
                            </span>
                            {(() => {
                              const shrinkOn = item.autoShrink ?? isSig;
                              const expandOn = Boolean(item.autoExpand);
                              return (
                                <>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onChangeStamps(
                                        stamps.map((s) =>
                                          s.id === item.id ? { ...s, autoShrink: !shrinkOn } : s
                                        )
                                      )
                                    }
                                    title={`Auto-Shrink is ${shrinkOn ? 'ON' : 'OFF'} (click to toggle)`}
                                    className={`font-sans px-1.5 py-0.5 rounded border transition-colors ${
                                      shrinkOn
                                        ? 'text-emerald-700 bg-emerald-50 border-emerald-200 hover:bg-emerald-100 font-medium'
                                        : 'text-slate-400 bg-slate-100 border-slate-200 hover:text-slate-600'
                                    }`}
                                  >
                                    Auto-Shrink
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onChangeStamps(
                                        stamps.map((s) =>
                                          s.id === item.id ? { ...s, autoExpand: !expandOn } : s
                                        )
                                      )
                                    }
                                    title={`Auto-Expand is ${expandOn ? 'ON' : 'OFF'} (click to toggle)`}
                                    className={`font-sans px-1.5 py-0.5 rounded border transition-colors ${
                                      expandOn
                                        ? 'text-blue-700 bg-blue-50 border-blue-200 hover:bg-blue-100 font-medium'
                                        : 'text-slate-400 bg-slate-100 border-slate-200 hover:text-slate-600'
                                    }`}
                                  >
                                    Auto-Expand
                                  </button>
                                </>
                              );
                            })()}
                          </div>
                        </div>

                        {/* Actions */}
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              onSelectAndArmStamp(item);
                              onClose();
                            }}
                            title="Arm & place on PDF"
                            className="px-2 py-1 text-[11px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded"
                          >
                            Place
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleVisible(item.id)}
                            title={isVisible ? 'Visible in dropdown (click to hide)' : 'Hidden from dropdown (click to show)'}
                            className={`p-1.5 rounded border ${
                              isVisible
                                ? 'border-slate-200 text-slate-700 hover:bg-slate-100'
                                : 'border-slate-200 text-slate-400 bg-slate-100 hover:text-slate-700'
                            }`}
                          >
                            {isVisible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDimensionsLinked(item.dimensionsLinked ?? true);
                              setEditingStamp({ ...item });
                              setMode('edit-item');
                            }}
                            title="Edit settings"
                            className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveItem(idx, idx - 1)}
                            title="Move up"
                            className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-30"
                          >
                            <ChevronUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === scopedItems.length - 1}
                            onClick={() => moveItem(idx, idx + 1)}
                            title="Move down"
                            className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-30"
                          >
                            <ChevronDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteStamp(item.id)}
                            title="Delete"
                            className="p-1.5 rounded border border-slate-200 text-red-600 hover:bg-red-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-2">
                  {scope === 'signature' ? (
                    <button
                      type="button"
                      onClick={() => setMode('sig-pick')}
                      className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Signature</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleOpenAddStamp}
                      className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                    >
                      <Stamp className="w-3.5 h-3.5" />
                      <span>Add Stamp</span>
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 border border-slate-300 rounded-md"
                >
                  Done
                </button>
              </div>
            </>
          )}

          {/* =============================================================== */}
          {/* VIEW 2: EDIT SIGNATURE OR STAMP                                 */}
          {/* =============================================================== */}
          {mode === 'edit-item' && editingStamp && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold text-slate-700">Display Name</span>
                  <input
                    type="text"
                    value={editingStamp.label}
                    onChange={(e) =>
                      setEditingStamp({ ...editingStamp, label: e.target.value })
                    }
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                  />
                </label>

                {editingStamp.kind === 'text-stamp' && (
                  <label className="block space-y-1">
                    <span className="text-[11px] font-semibold text-slate-700">Stamp Text</span>
                    <input
                      type="text"
                      value={editingStamp.text || ''}
                      onChange={(e) =>
                        setEditingStamp({ ...editingStamp, text: e.target.value })
                      }
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded uppercase font-semibold focus:outline-none focus:border-blue-500"
                    />
                  </label>
                )}
              </div>

              {/* Remembered Size Section with Linked Bracket Control */}
              <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-700">Remembered size</span>
                  <label className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editingStamp.updateSizeOnPdfResize !== false}
                      onChange={(e) =>
                        setEditingStamp({
                          ...editingStamp,
                          updateSizeOnPdfResize: e.target.checked,
                        })
                      }
                      className="accent-blue-600"
                    />
                    <span>Updated when resized on PDF</span>
                  </label>
                </div>

                <div className="flex items-center gap-1.5">
                  <div className="flex flex-col gap-1.5 flex-1 max-w-[230px]">
                    <label className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-slate-600 w-20">
                        Height (pt)
                      </span>
                      <input
                        type="number"
                        min={4}
                        max={400}
                        step={0.5}
                        value={Math.round((editingStamp.defaultHeightPt ?? 54) * 10) / 10}
                        onChange={(e) => {
                          const parsed = parseFloat(e.target.value);
                          if (!Number.isFinite(parsed)) return;
                          const nextH = Math.max(4, Math.min(400, parsed));
                          if (dimensionsLinked) {
                            const oldW = editingStamp.defaultWidthPt || 150;
                            const oldH = editingStamp.defaultHeightPt || 54;
                            const ratio = oldW / Math.max(1, oldH);
                            const nextW = Math.max(
                              12,
                              Math.min(600, Math.round(nextH * ratio * 10) / 10)
                            );
                            setEditingStamp({
                              ...editingStamp,
                              defaultHeightPt: nextH,
                              defaultWidthPt: nextW,
                            });
                          } else {
                            setEditingStamp({
                              ...editingStamp,
                              defaultHeightPt: nextH,
                            });
                          }
                        }}
                        className="flex-1 min-w-0 px-2 py-1 text-xs font-mono border border-slate-300 bg-white rounded focus:outline-none focus:border-blue-500"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-slate-600 w-20">
                        Width (pt)
                      </span>
                      <input
                        type="number"
                        min={12}
                        max={600}
                        step={0.5}
                        value={Math.round((editingStamp.defaultWidthPt ?? 150) * 10) / 10}
                        onChange={(e) => {
                          const parsed = parseFloat(e.target.value);
                          if (!Number.isFinite(parsed)) return;
                          const nextW = Math.max(12, Math.min(600, parsed));
                          if (dimensionsLinked) {
                            const oldW = editingStamp.defaultWidthPt || 150;
                            const oldH = editingStamp.defaultHeightPt || 54;
                            const ratio = oldH / Math.max(1, oldW);
                            const nextH = Math.max(
                              4,
                              Math.min(400, Math.round(nextW * ratio * 10) / 10)
                            );
                            setEditingStamp({
                              ...editingStamp,
                              defaultWidthPt: nextW,
                              defaultHeightPt: nextH,
                            });
                          } else {
                            setEditingStamp({
                              ...editingStamp,
                              defaultWidthPt: nextW,
                            });
                          }
                        }}
                        className="flex-1 min-w-0 px-2 py-1 text-xs font-mono border border-slate-300 bg-white rounded focus:outline-none focus:border-blue-500"
                      />
                    </label>
                  </div>

                  {/* Bracket & Link / Broken-Chain Toggle Control */}
                  <div className="relative flex items-center justify-center w-[24px] h-[52px] shrink-0">
                    <svg
                      width="24"
                      height="52"
                      viewBox="0 0 24 52"
                      fill="none"
                      className="absolute inset-0 pointer-events-none"
                    >
                      {dimensionsLinked ? (
                        <path
                          d="M 1 12 L 12 12 L 12 40 L 1 40"
                          stroke="#2563EB"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      ) : (
                        <>
                          <path
                            d="M 1 12 L 12 12 L 12 17"
                            stroke="#94A3B8"
                            strokeWidth="1.4"
                            strokeDasharray="2.5 2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                          <path
                            d="M 12 35 L 12 40 L 1 40"
                            stroke="#94A3B8"
                            strokeWidth="1.4"
                            strokeDasharray="2.5 2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </>
                      )}
                    </svg>
                    <button
                      type="button"
                      onClick={() => setDimensionsLinked((v) => !v)}
                      title={
                        dimensionsLinked
                          ? 'Aspect ratio linked (click to unlock)'
                          : 'Aspect ratio unlinked (click to lock proportions)'
                      }
                      aria-pressed={dimensionsLinked}
                      style={{ zIndex: OVERLAY_TIER_Z.LOCAL_CONTROL }}
                      className={`relative w-[20px] h-[20px] rounded-full flex items-center justify-center border transition-colors shadow-sm ${
                        dimensionsLinked
                          ? 'bg-blue-50 border-blue-500 text-blue-700 hover:bg-blue-100'
                          : 'bg-white border-slate-300 text-slate-400 hover:text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {dimensionsLinked ? (
                        <Link className="w-3 h-3" />
                      ) : (
                        <Unlink className="w-3 h-3" />
                      )}
                    </button>
                  </div>
                </div>

                {!dimensionsLinked && (
                  <p className="text-[11px] leading-snug text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
                    Unlocking dimensions allows you to stretch or squash your signature. Keeping them linked preserves its natural proportions so it doesn&apos;t look distorted.
                  </p>
                )}
              </div>

              {editingStamp.kind === 'symbol-stamp' && (
                <div className="p-3 rounded-md bg-slate-50 border border-slate-200 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-700">Symbol Color</span>
                    <MsPaintColorPicker
                      label="Symbol Color"
                      value={editingStamp.textColor || editingStamp.color || '#0F172A'}
                      presets={STAMP_COLOR_PRESETS}
                      onChange={(c) =>
                        setEditingStamp({
                          ...editingStamp,
                          color: c,
                          textColor: c,
                        })
                      }
                    />
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-[11px] font-medium text-slate-600 w-28 shrink-0">
                      Symbol Opacity
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={editingStamp.textOpacity ?? 1}
                      onChange={(e) =>
                        setEditingStamp({
                          ...editingStamp,
                          textOpacity: parseFloat(e.target.value),
                        })
                      }
                      className="flex-1 accent-blue-600 h-1.5 cursor-pointer"
                    />
                    <span className="text-[11px] font-mono tabular-nums text-slate-800 w-10 text-right">
                      {Math.round((editingStamp.textOpacity ?? 1) * 100)}%
                    </span>
                  </div>
                </div>
              )}

              {editingStamp.kind === 'text-stamp' && (
                <div className="p-3 rounded-md bg-slate-50 border border-slate-200 space-y-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[11px] font-semibold text-slate-700">Live Preview</span>
                    <div
                      style={CHECKERBOARD_STYLE}
                      className="px-4 py-2 rounded border border-slate-300 flex items-center justify-center"
                    >
                      <span
                        className="px-2.5 py-0.5 rounded text-xs font-bold tracking-wider uppercase"
                        style={{
                          borderStyle: 'solid',
                          borderWidth:
                            (editingStamp.borderColor ?? editingStamp.color) === 'transparent' ||
                            (editingStamp.borderOpacity ?? 1) <= 0
                              ? 0
                              : 2,
                          borderColor: stampColorToRgba(
                            editingStamp.borderColor ?? editingStamp.color,
                            editingStamp.borderOpacity ?? 1,
                            '#DC2626'
                          ),
                          backgroundColor: stampColorToRgba(
                            editingStamp.fillColor ?? 'transparent',
                            editingStamp.fillOpacity ?? 1,
                            'transparent'
                          ),
                          color: stampColorToRgba(
                            editingStamp.textColor ?? editingStamp.color,
                            editingStamp.textOpacity ?? 1,
                            '#DC2626'
                          ),
                        }}
                      >
                        {editingStamp.text || 'STAMP'}
                      </span>
                    </div>
                  </div>

                  {/* Independent Border Color & Opacity */}
                  <div className="space-y-1.5 pt-1 border-t border-slate-200">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-700">Border Color</span>
                      <MsPaintColorPicker
                        label="Border Color"
                        value={editingStamp.borderColor ?? editingStamp.color ?? '#DC2626'}
                        allowTransparent
                        presets={[...STAMP_COLOR_PRESETS, 'transparent']}
                        onChange={(c) =>
                          setEditingStamp({
                            ...editingStamp,
                            borderColor: c,
                            borderOpacity: c === 'transparent' ? 0 : editingStamp.borderOpacity || 1,
                            ...(c === 'transparent' ? { snapBorders: false } : {}),
                          })
                        }
                      />
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-[11px] text-slate-600 w-24 shrink-0">Border Opacity</span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        disabled={(editingStamp.borderColor ?? editingStamp.color) === 'transparent'}
                        value={
                          (editingStamp.borderColor ?? editingStamp.color) === 'transparent'
                            ? 0
                            : editingStamp.borderOpacity ?? 1
                        }
                        onChange={(e) => {
                          const val = parseFloat(e.target.value);
                          setEditingStamp({
                            ...editingStamp,
                            borderOpacity: val,
                            ...(val <= 0 ? { snapBorders: false } : {}),
                          });
                        }}
                        className="flex-1 accent-blue-600 h-1.5 cursor-pointer disabled:opacity-40"
                      />
                      <span className="text-[11px] font-mono tabular-nums text-slate-800 w-10 text-right">
                        {Math.round(
                          ((editingStamp.borderColor ?? editingStamp.color) === 'transparent'
                            ? 0
                            : editingStamp.borderOpacity ?? 1) * 100
                        )}
                        %
                      </span>
                    </div>
                  </div>

                  {/* Independent Fill Color & Opacity */}
                  <div className="space-y-1.5 pt-1 border-t border-slate-200">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-700">Fill Color</span>
                      <MsPaintColorPicker
                        label="Fill Color"
                        value={editingStamp.fillColor ?? 'transparent'}
                        allowTransparent
                        presets={STAMP_BG_COLOR_PRESETS}
                        onChange={(c) =>
                          setEditingStamp({
                            ...editingStamp,
                            fillColor: c,
                            fillOpacity: c === 'transparent' ? 0 : editingStamp.fillOpacity || 1,
                          })
                        }
                      />
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-[11px] text-slate-600 w-24 shrink-0">Fill Opacity</span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        disabled={(editingStamp.fillColor ?? 'transparent') === 'transparent'}
                        value={
                          (editingStamp.fillColor ?? 'transparent') === 'transparent'
                            ? 0
                            : editingStamp.fillOpacity ?? 1
                        }
                        onChange={(e) =>
                          setEditingStamp({
                            ...editingStamp,
                            fillOpacity: parseFloat(e.target.value),
                          })
                        }
                        className="flex-1 accent-blue-600 h-1.5 cursor-pointer disabled:opacity-40"
                      />
                      <span className="text-[11px] font-mono tabular-nums text-slate-800 w-10 text-right">
                        {Math.round(
                          ((editingStamp.fillColor ?? 'transparent') === 'transparent'
                            ? 0
                            : editingStamp.fillOpacity ?? 1) * 100
                        )}
                        %
                      </span>
                    </div>
                  </div>

                  {/* Independent Text Color & Opacity */}
                  <div className="space-y-1.5 pt-1 border-t border-slate-200">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-700">Text Color</span>
                      <MsPaintColorPicker
                        label="Text Color"
                        value={editingStamp.textColor ?? editingStamp.color ?? '#DC2626'}
                        presets={STAMP_COLOR_PRESETS}
                        onChange={(c) =>
                          setEditingStamp({
                            ...editingStamp,
                            color: c,
                            textColor: c,
                          })
                        }
                      />
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-[11px] text-slate-600 w-24 shrink-0">Text Opacity</span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={editingStamp.textOpacity ?? 1}
                        onChange={(e) =>
                          setEditingStamp({
                            ...editingStamp,
                            textOpacity: parseFloat(e.target.value),
                          })
                        }
                        className="flex-1 accent-blue-600 h-1.5 cursor-pointer"
                      />
                      <span className="text-[11px] font-mono tabular-nums text-slate-800 w-10 text-right">
                        {Math.round((editingStamp.textOpacity ?? 1) * 100)}%
                      </span>
                    </div>
                  </div>
                </div>
              )}

              <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-2">
                <div className="text-[11px] font-semibold text-slate-700">
                  Line-Fit &amp; Dropdown Options
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editingStamp.visible !== false}
                    onChange={(e) =>
                      setEditingStamp({ ...editingStamp, visible: e.target.checked })
                    }
                    className="accent-blue-600"
                  />
                  <span>Show in ribbon Signature &amp; Stamps dropdown</span>
                </label>
                <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editingStamp.autoShrink ?? editingStamp.kind === 'signature-image'}
                    onChange={(e) =>
                      setEditingStamp({ ...editingStamp, autoShrink: e.target.checked })
                    }
                    className="accent-blue-600 mt-0.5"
                  />
                  <span>
                    <strong>Auto Shrink</strong> (default ON) — Shrink proportionally when snapped so it stays within writing-line ends and avoids intersecting nearby text/lines above, left, or right.
                  </span>
                </label>
                <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(editingStamp.autoExpand)}
                    onChange={(e) =>
                      setEditingStamp({ ...editingStamp, autoExpand: e.target.checked })
                    }
                    className="accent-blue-600 mt-0.5"
                  />
                  <span>
                    <strong>Auto Expand</strong> (default OFF) — Grow proportionally when snapped up to the writing-line ends or nearby text/lines above, left, or right.
                  </span>
                </label>
              </div>

              {editingStamp.kind === 'text-stamp' &&
                (() => {
                  const editBorderHidden =
                    (editingStamp.borderColor ?? editingStamp.color) === 'transparent' ||
                    (editingStamp.borderOpacity ?? 1) <= 0;
                  const editSnapWritingLine = editingStamp.snapWritingLine !== false;
                  const editSnapBorders =
                    typeof editingStamp.snapBorders === 'boolean'
                      ? editingStamp.snapBorders
                      : !editBorderHidden;
                  const editBorderSnapAlign: 'center' | 'outer-edge' =
                    editingStamp.borderSnapAlign === 'outer-edge' ? 'outer-edge' : 'center';
                  return (
                    <TextStampSnapAimingSection
                      snapWritingLine={editSnapWritingLine}
                      snapBorders={editSnapBorders}
                      borderSnapAlign={editBorderSnapAlign}
                      borderHidden={editBorderHidden}
                      borderAccentColor={editingStamp.borderColor ?? editingStamp.color ?? '#DC2626'}
                      onChangeSnapWritingLine={(next) =>
                        setEditingStamp({ ...editingStamp, snapWritingLine: next })
                      }
                      onChangeSnapBorders={(next) =>
                        setEditingStamp({ ...editingStamp, snapBorders: next })
                      }
                      onChangeBorderSnapAlign={(next) =>
                        setEditingStamp({ ...editingStamp, borderSnapAlign: next })
                      }
                    />
                  );
                })()}

              {(editingStamp.kind === 'symbol-stamp' || editingStamp.kind === 'text-stamp') &&
                (() => {
                  const isSymEdit = editingStamp.kind === 'symbol-stamp';
                  const anchorStageDisabled = !isSymEdit && editingStamp.snapWritingLine === false;
                  const defSnap = getDefaultAddStampSnap(isSymEdit ? 'symbols' : 'text');
                  const editCenterX = editingStamp.centerOffsetX ?? defSnap.centerX;
                  const editWritingY = editingStamp.writingLineOffsetY ?? defSnap.writingY;
                  const editSymbolDef = editingStamp.symbolId
                    ? getStampSymbolById(editingStamp.symbolId)
                    : undefined;
                  const editTextLabel = editingStamp.text || 'APPROVED';

                  if (isSymEdit) {
                    const symAspectRatio =
                      (editingStamp.defaultWidthPt || 48) /
                      Math.max(1, editingStamp.defaultHeightPt || 48);
                    return (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {/* Card 1: Line Snap Point */}
                        <div className="p-2.5 rounded-md border border-slate-200 bg-slate-50 flex flex-col gap-2">
                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-1.5">
                              <div className="text-[11px] font-semibold text-slate-800">
                                Line Snap Point
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  setEditingStamp({
                                    ...editingStamp,
                                    centerOffsetX: defSnap.centerX,
                                    writingLineOffsetY: defSnap.writingY,
                                  })
                                }
                                className="px-2 py-0.5 text-[10px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded shrink-0"
                              >
                                Reset Auto
                              </button>
                            </div>
                            <div className="flex items-center justify-between gap-1.5">
                              <div className="text-[10px] text-slate-500 leading-tight">
                                Drag crosshair (default 50% X, 100% Y).
                              </div>
                              <span className="text-[10px] font-mono tabular-nums text-slate-600 bg-white px-1.5 py-0.5 rounded border border-slate-200 shrink-0">
                                X:{Math.round(editCenterX * 100)}% · Y:{Math.round(editWritingY * 100)}%
                              </span>
                            </div>
                          </div>

                          <div className="flex-1 flex items-center justify-center py-2">
                            <div
                              ref={editStampStageRef}
                              style={{
                                ...CHECKERBOARD_STYLE,
                                width: 96,
                                height: 96,
                              }}
                              onPointerDown={(e) => {
                                e.preventDefault();
                                editStampSnapDragRef.current = true;
                                e.currentTarget.setPointerCapture(e.pointerId);
                                updateEditStampSnapFromClientPos(e.clientX, e.clientY);
                              }}
                              onPointerMove={(e) => {
                                if (!editStampSnapDragRef.current) return;
                                updateEditStampSnapFromClientPos(e.clientX, e.clientY);
                              }}
                              onPointerUp={(e) => {
                                editStampSnapDragRef.current = false;
                                try {
                                  e.currentTarget.releasePointerCapture(e.pointerId);
                                } catch {
                                  // ignore
                                }
                              }}
                              className="relative rounded border border-slate-300 select-none flex items-center justify-center overflow-visible cursor-crosshair"
                              title="Click or drag anywhere on the symbol preview to set its line snap point"
                            >
                              {editSymbolDef ? (
                                <StampSymbolSvg
                                  symbol={editSymbolDef}
                                  color={editingStamp.textColor || editingStamp.color || '#0F172A'}
                                  opacity={editingStamp.textOpacity ?? 1}
                                  className="w-full h-full p-1 block pointer-events-none"
                                />
                              ) : editingStamp.imageDataUrl ? (
                                <img
                                  src={editingStamp.imageDataUrl}
                                  alt={editingStamp.label}
                                  className="w-full h-full p-1 object-contain pointer-events-none"
                                  style={{ opacity: editingStamp.textOpacity ?? 1 }}
                                />
                              ) : null}

                              {/* Vertical Center Snap Guide (Continuous) */}
                              <div
                                className="absolute top-0 bottom-0 w-px bg-cyan-500 pointer-events-none"
                                style={{ left: `${editCenterX * 100}%` }}
                              />
                              {/* Horizontal Baseline / Anchor Guide (Continuous) */}
                              <div
                                className="absolute left-0 right-0 h-px bg-blue-600 pointer-events-none"
                                style={{ top: `${editWritingY * 100}%` }}
                              />
                              {/* Draggable Crosshair Handle (Hollow Circle Indicator) */}
                              <div
                                className="absolute w-4 h-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-transparent border-2 border-blue-600 shadow-sm ring-1 ring-blue-500/30 pointer-events-none"
                                style={{
                                  left: `${editCenterX * 100}%`,
                                  top: `${editWritingY * 100}%`,
                                }}
                              />
                            </div>
                          </div>
                        </div>

                        {/* Card 2: Cell Center Point */}
                        <SymbolCellCenterStage
                          symbolDef={editSymbolDef}
                          imageDataUrl={editingStamp.imageDataUrl}
                          label={editingStamp.label}
                          color={editingStamp.textColor || editingStamp.color || '#0F172A'}
                          opacity={editingStamp.textOpacity ?? 1}
                          aspectRatio={symAspectRatio}
                          cellCenterOffsetX={editingStamp.cellCenterOffsetX ?? 0.5}
                          cellCenterOffsetY={editingStamp.cellCenterOffsetY ?? 0.5}
                          onChange={(nx, ny) =>
                            setEditingStamp((prev) =>
                              prev
                                ? { ...prev, cellCenterOffsetX: nx, cellCenterOffsetY: ny }
                                : prev
                            )
                          }
                        />
                      </div>
                    );
                  }

                  return (
                    <div
                      className={`p-2.5 rounded-md border border-slate-200 bg-slate-50 space-y-2 ${
                        anchorStageDisabled ? 'opacity-60' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="text-[11px] font-semibold text-slate-800">
                            Snap Anchor Point (Drag Crosshair)
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {anchorStageDisabled
                              ? 'Enable "Snap Writing Line" above to adjust the text baseline anchor point.'
                              : 'Auto-defaults to centered font baseline (50% X, 68% Y).'}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[10px] font-mono tabular-nums text-slate-600 bg-white px-1.5 py-0.5 rounded border border-slate-200">
                            X:{Math.round(editCenterX * 100)}% · Y:{Math.round(editWritingY * 100)}%
                          </span>
                          <button
                            type="button"
                            disabled={anchorStageDisabled}
                            onClick={() =>
                              setEditingStamp({
                                ...editingStamp,
                                centerOffsetX: defSnap.centerX,
                                writingLineOffsetY: defSnap.writingY,
                              })
                            }
                            className="px-2 py-0.5 text-[10px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            Reset Auto
                          </button>
                        </div>
                      </div>

                      <div className={`flex justify-center py-2 ${anchorStageDisabled ? 'pointer-events-none opacity-65' : ''}`}>
                        <div
                          ref={editStampStageRef}
                          style={{
                            ...CHECKERBOARD_STYLE,
                            width: Math.max(
                              120,
                              Math.min(240, (editTextLabel.trim().length || 8) * 12 + 34)
                            ),
                            height: 52,
                          }}
                          onPointerDown={(e) => {
                            if (anchorStageDisabled) return;
                            e.preventDefault();
                            editStampSnapDragRef.current = true;
                            e.currentTarget.setPointerCapture(e.pointerId);
                            updateEditStampSnapFromClientPos(e.clientX, e.clientY);
                          }}
                          onPointerMove={(e) => {
                            if (anchorStageDisabled || !editStampSnapDragRef.current) return;
                            updateEditStampSnapFromClientPos(e.clientX, e.clientY);
                          }}
                          onPointerUp={(e) => {
                            editStampSnapDragRef.current = false;
                            try {
                              e.currentTarget.releasePointerCapture(e.pointerId);
                            } catch {
                              // ignore
                            }
                          }}
                          className={`relative rounded border border-slate-300 select-none flex items-center justify-center overflow-visible ${
                            anchorStageDisabled ? 'cursor-not-allowed' : 'cursor-crosshair'
                          }`}
                          title={
                            anchorStageDisabled
                              ? 'Enable Snap Writing Line to adjust the anchor point'
                              : 'Click or drag anywhere on the stamp preview to set its snap point'
                          }
                        >
                          <div
                            className="w-full h-full flex items-center justify-center rounded px-2 font-bold tracking-wider uppercase pointer-events-none select-none truncate"
                            style={{
                              fontSize: 16,
                              borderStyle: 'solid',
                              borderWidth:
                                (editingStamp.borderColor ?? editingStamp.color) ===
                                  'transparent' || (editingStamp.borderOpacity ?? 1) <= 0
                                  ? 0
                                  : 2,
                              borderColor: stampColorToRgba(
                                editingStamp.borderColor ?? editingStamp.color,
                                editingStamp.borderOpacity ?? 1,
                                '#DC2626'
                              ),
                              backgroundColor: stampColorToRgba(
                                editingStamp.fillColor ?? 'transparent',
                                editingStamp.fillOpacity ?? 1,
                                'transparent'
                              ),
                              color: stampColorToRgba(
                                editingStamp.textColor ?? editingStamp.color,
                                editingStamp.textOpacity ?? 1,
                                '#DC2626'
                              ),
                            }}
                          >
                            {editTextLabel}
                          </div>

                          {/* Vertical Center Snap Guide (Continuous) */}
                          <div
                            className="absolute top-0 bottom-0 w-px bg-cyan-500 pointer-events-none"
                            style={{ left: `${editCenterX * 100}%` }}
                          />
                          {/* Horizontal Baseline / Anchor Guide (Continuous) */}
                          <div
                            className="absolute left-0 right-0 h-px bg-blue-600 pointer-events-none"
                            style={{ top: `${editWritingY * 100}%` }}
                          />
                          {/* Draggable Crosshair Handle (Hollow Circle Indicator) */}
                          <div
                            className="absolute w-4 h-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-transparent border-2 border-blue-600 shadow-sm ring-1 ring-blue-500/30 pointer-events-none"
                            style={{
                              left: `${editCenterX * 100}%`,
                              top: `${editWritingY * 100}%`,
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })()}

              {editingStamp.kind === 'signature-image' && editingStamp.imageDataUrl && (
                <div className="flex items-center justify-between p-2.5 rounded-md border border-slate-200 bg-white">
                  <div className="text-[11px] text-slate-600">
                    Writing Line Anchor: <span className="font-mono">{Math.round((editingStamp.writingLineOffsetY ?? 0.85) * 100)}%</span> · Center Anchor: <span className="font-mono">{Math.round((editingStamp.centerOffsetX ?? 0.5) * 100)}%</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => openEditCalibration(editingStamp)}
                    className="px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded"
                  >
                    Re-calibrate Alignment...
                  </button>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setMode('list')}
                  className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md"
                >
                  Back
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const defEditSnap =
                      editingStamp.kind === 'symbol-stamp' || editingStamp.kind === 'text-stamp'
                        ? getDefaultAddStampSnap(
                            editingStamp.kind === 'symbol-stamp' ? 'symbols' : 'text'
                          )
                        : null;
                    const editHasVisBorder = Boolean(
                      (editingStamp.borderColor ?? editingStamp.color) !== 'transparent' &&
                        (editingStamp.borderOpacity ?? 1) > 0 &&
                        (editingStamp.borderWidth ?? 2) > 0
                    );
                    const savedItem: PredefinedStamp = {
                      ...editingStamp,
                      dimensionsLinked,
                      ...(defEditSnap
                        ? {
                            centerOffsetX: editingStamp.centerOffsetX ?? defEditSnap.centerX,
                            writingLineOffsetY:
                              editingStamp.writingLineOffsetY ?? defEditSnap.writingY,
                          }
                        : {}),
                      ...(editingStamp.kind === 'symbol-stamp'
                        ? {
                            cellCenterOffsetX: editingStamp.cellCenterOffsetX ?? 0.5,
                            cellCenterOffsetY: editingStamp.cellCenterOffsetY ?? 0.5,
                          }
                        : {}),
                      ...(editingStamp.kind === 'text-stamp'
                        ? {
                            snapWritingLine: editingStamp.snapWritingLine !== false,
                            snapBorders:
                              typeof editingStamp.snapBorders === 'boolean'
                                ? editingStamp.snapBorders
                                : editHasVisBorder,
                            borderSnapAlign:
                              editingStamp.borderSnapAlign === 'outer-edge'
                                ? 'outer-edge'
                                : 'center',
                          }
                        : {}),
                    };
                    onChangeStamps(
                      stamps.map((s) => (s.id === savedItem.id ? savedItem : s))
                    );
                    setMode('list');
                  }}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                >
                  Save Changes
                </button>
              </div>
            </div>
          )}

          {/* =============================================================== */}
          {/* VIEW 3: ADD STAMP (TABBED: SYMBOLS DEFAULT + TEXT)              */}
          {/* =============================================================== */}
          {mode === 'add-stamp' && (
            <div className="space-y-3">
              {/* Tabs */}
              <div className="flex items-center gap-1 border-b border-slate-200 pb-2">
                <button
                  type="button"
                  onClick={() => {
                    setAddStampTab('symbols');
                    if (!newStampSnapTouched) {
                      const defSnap = getDefaultAddStampSnap('symbols');
                      setNewStampCenterX(defSnap.centerX);
                      setNewStampWritingY(defSnap.writingY);
                    }
                  }}
                  className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors ${
                    addStampTab === 'symbols'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  Symbols
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAddStampTab('text');
                    if (!newStampSnapTouched) {
                      const defSnap = getDefaultAddStampSnap('text');
                      setNewStampCenterX(defSnap.centerX);
                      setNewStampWritingY(defSnap.writingY);
                    }
                  }}
                  className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors ${
                    addStampTab === 'text'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  Text
                </button>
              </div>

              {addStampTab === 'symbols' ? (
                <div className="space-y-3">
                  {/* Search & Category Filter */}
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative flex-1 min-w-[180px]">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={symSearch}
                        onChange={(e) => setSymSearch(e.target.value)}
                        placeholder="Search symbols, Wingdings, Wingdings 2, Webdings..."
                        className="w-full pl-8 pr-7 py-1.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                      />
                      {symSearch && (
                        <button
                          type="button"
                          onClick={() => setSymSearch('')}
                          aria-label="Clear symbol search"
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {(
                        [
                          { id: 'all', label: 'All' },
                          { id: 'standard', label: 'Standard' },
                          { id: 'wingdings', label: 'Wingdings' },
                          { id: 'wingdings2', label: 'Wingdings 2' },
                          { id: 'webdings', label: 'Webdings' },
                        ] as const
                      ).map((cat) => (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => setSymCategory(cat.id)}
                          className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors ${
                            symCategory === cat.id
                              ? 'bg-blue-50 border-blue-500 text-blue-700'
                              : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          {cat.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Symbol Grid (Grouped by Category) */}
                  <div className="max-h-56 overflow-y-auto p-2 rounded-md border border-slate-200 bg-slate-50 space-y-2.5">
                    {filteredSymbols.length === 0 ? (
                      <div className="py-6 text-center text-xs text-slate-400">
                        No symbols match &ldquo;{symSearch}&rdquo;.
                      </div>
                    ) : (
                      (
                        [
                          { id: 'standard', label: 'Standard' },
                          { id: 'wingdings', label: 'Wingdings' },
                          { id: 'wingdings2', label: 'Wingdings 2' },
                          { id: 'webdings', label: 'Webdings' },
                        ] as const
                      ).map((group) => {
                        const groupItems = filteredSymbols.filter((s) => s.category === group.id);
                        if (groupItems.length === 0) return null;
                        return (
                          <div key={group.id} className="space-y-1">
                            {symCategory === 'all' && (
                              <div className="flex items-center justify-between px-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                                <span>{group.label}</span>
                                <span className="text-[9px] font-normal text-slate-400">
                                  {groupItems.length}
                                </span>
                              </div>
                            )}
                            <div className="grid grid-cols-4 sm:grid-cols-6 gap-1.5">
                              {groupItems.map((sym) => {
                                const isPicked = activeSymbolDef?.id === sym.id;
                                const metaTooltip = sym.equivLabel
                                  ? ` — ${sym.equivLabel}${sym.charCode ? ` (Key '${sym.charCode}')` : ''}`
                                  : sym.category === 'standard'
                                  ? ' — Standard Vector Symbol'
                                  : '';
                                return (
                                  <button
                                    key={sym.id}
                                    type="button"
                                    title={`${sym.name}${metaTooltip}`}
                                    onClick={() => {
                                      setSelectedSymbolId(sym.id);
                                      if (!symLabelTouched) setSymLabel(sym.name);
                                    }}
                                    className={`relative flex flex-col items-center justify-center gap-1 p-2 rounded border text-center transition-colors ${
                                      isPicked
                                        ? 'bg-blue-50 border-blue-600 ring-1 ring-blue-500'
                                        : 'bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                                    }`}
                                  >
                                    {sym.charCode && (
                                      <span className="absolute top-0.5 right-1 text-[8px] font-mono text-slate-400 leading-none">
                                        {sym.charCode}
                                      </span>
                                    )}
                                    <StampSymbolSvg
                                      symbol={sym}
                                      color={symColor}
                                      opacity={symOpacity}
                                      className="w-6 h-6 block"
                                    />
                                    <span className="text-[9px] font-medium text-slate-700 truncate w-full leading-tight">
                                      {sym.name}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                  {/* Live Transparent Preview (No Border) + Label */}
                  <div className="flex items-center gap-3">
                    <div
                      style={CHECKERBOARD_STYLE}
                      className="w-20 h-14 rounded border border-slate-300 flex items-center justify-center shrink-0"
                      title="Transparent background, no border"
                    >
                      {activeSymbolDef && (
                        <StampSymbolSvg
                          symbol={activeSymbolDef}
                          color={symColor}
                          opacity={symOpacity}
                          className="w-9 h-9 block"
                        />
                      )}
                    </div>
                    <label className="flex-1 block space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-slate-700">Stamp Label</span>
                        {activeSymbolDef?.equivLabel && (
                          <span className="text-[10px] font-medium text-slate-500">
                            {activeSymbolDef.equivLabel}
                            {activeSymbolDef.charCode ? ` · Key '${activeSymbolDef.charCode}'` : ''}
                          </span>
                        )}
                      </div>
                      <input
                        type="text"
                        value={symLabel}
                        onChange={(e) => {
                          setSymLabelTouched(true);
                          setSymLabel(e.target.value);
                        }}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                      />
                    </label>
                  </div>

                  {/* Color Picker & Opacity */}
                  <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-700">Symbol Color</span>
                      <MsPaintColorPicker
                        label="Symbol Color"
                        value={symColor}
                        presets={STAMP_COLOR_PRESETS}
                        onChange={(c) => setSymColor(c)}
                      />
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-[11px] text-slate-600 w-24 shrink-0">Opacity</span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={symOpacity}
                        onChange={(e) => setSymOpacity(parseFloat(e.target.value))}
                        className="flex-1 accent-blue-600 h-1.5 cursor-pointer"
                      />
                      <span className="text-[11px] font-mono tabular-nums text-slate-800 w-10 text-right">
                        {Math.round(symOpacity * 100)}%
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-5 pt-0.5 text-xs text-slate-700">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={symAutoShrink}
                        onChange={(e) => setSymAutoShrink(e.target.checked)}
                        className="accent-blue-600"
                      />
                      <span>Auto Shrink</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={symAutoExpand}
                        onChange={(e) => setSymAutoExpand(e.target.checked)}
                        className="accent-blue-600"
                      />
                      <span>Auto Expand</span>
                    </label>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="space-y-1">
                    <span className="text-[11px] font-semibold text-slate-700">Quick Templates</span>
                    <div className="flex flex-wrap gap-1.5">
                      {STAMP_TEMPLATES.map((tpl) => (
                        <button
                          key={tpl.label}
                          type="button"
                          onClick={() => {
                            setNewStampLabel(tpl.label);
                            setNewStampText(tpl.text);
                            setNewStampBorderColor(tpl.color);
                            setNewStampTextColor(tpl.color);
                          }}
                          className="px-2 py-1 text-[11px] font-medium rounded border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 text-slate-700"
                        >
                          {tpl.text}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="text-[11px] font-semibold text-slate-700">List Name</span>
                      <input
                        type="text"
                        value={newStampLabel}
                        onChange={(e) => setNewStampLabel(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] font-semibold text-slate-700">Stamp Text</span>
                      <input
                        type="text"
                        value={newStampText}
                        onChange={(e) => setNewStampText(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs font-bold uppercase border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                      />
                    </label>
                  </div>

                  {/* Live Checkerboard Preview */}
                  <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-md border border-slate-200 bg-slate-50">
                    <span className="text-[11px] font-semibold text-slate-700">Live Preview</span>
                    <div
                      style={CHECKERBOARD_STYLE}
                      className="px-4 py-2 rounded border border-slate-300 flex items-center justify-center"
                    >
                      <span
                        className="px-3 py-1 rounded text-xs font-bold tracking-wider uppercase"
                        style={{
                          borderStyle: 'solid',
                          borderWidth:
                            newStampBorderColor === 'transparent' || newStampBorderOpacity <= 0
                              ? 0
                              : 2,
                          borderColor: stampColorToRgba(
                            newStampBorderColor,
                            newStampBorderOpacity,
                            '#16A34A'
                          ),
                          backgroundColor: stampColorToRgba(
                            newStampFillColor,
                            newStampFillOpacity,
                            'transparent'
                          ),
                          color: stampColorToRgba(
                            newStampTextColor,
                            newStampTextOpacity,
                            '#16A34A'
                          ),
                        }}
                      >
                        {newStampText || 'STAMP'}
                      </span>
                    </div>
                  </div>

                  {/* Independent Border / Fill / Text Colors & Opacities */}
                  <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-2.5">
                    {/* Border */}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-slate-700">Border Color</span>
                        <MsPaintColorPicker
                          label="Border Color"
                          value={newStampBorderColor}
                          allowTransparent
                          presets={[...STAMP_COLOR_PRESETS, 'transparent']}
                          onChange={(c) => {
                            setNewStampBorderColor(c);
                            if (c === 'transparent') {
                              setNewStampSnapBorders(false);
                            } else if (newStampBorderOpacity === 0) {
                              setNewStampBorderOpacity(1);
                            }
                          }}
                        />
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-[11px] text-slate-600 w-24 shrink-0">Border Opacity</span>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.05}
                          disabled={newStampBorderColor === 'transparent'}
                          value={newStampBorderColor === 'transparent' ? 0 : newStampBorderOpacity}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value);
                            setNewStampBorderOpacity(val);
                            if (val <= 0) {
                              setNewStampSnapBorders(false);
                            }
                          }}
                          className="flex-1 accent-blue-600 h-1.5 cursor-pointer disabled:opacity-40"
                        />
                        <span className="text-[11px] font-mono tabular-nums text-slate-800 w-10 text-right">
                          {Math.round(
                            (newStampBorderColor === 'transparent' ? 0 : newStampBorderOpacity) * 100
                          )}
                          %
                        </span>
                      </div>
                    </div>

                    {/* Fill */}
                    <div className="space-y-1 pt-1.5 border-t border-slate-200">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-slate-700">Fill Color</span>
                        <MsPaintColorPicker
                          label="Fill Color"
                          value={newStampFillColor}
                          allowTransparent
                          presets={STAMP_BG_COLOR_PRESETS}
                          onChange={(c) => {
                            setNewStampFillColor(c);
                            if (c !== 'transparent' && newStampFillOpacity === 0) {
                              setNewStampFillOpacity(1);
                            }
                          }}
                        />
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-[11px] text-slate-600 w-24 shrink-0">Fill Opacity</span>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.05}
                          disabled={newStampFillColor === 'transparent'}
                          value={newStampFillColor === 'transparent' ? 0 : newStampFillOpacity}
                          onChange={(e) => setNewStampFillOpacity(parseFloat(e.target.value))}
                          className="flex-1 accent-blue-600 h-1.5 cursor-pointer disabled:opacity-40"
                        />
                        <span className="text-[11px] font-mono tabular-nums text-slate-800 w-10 text-right">
                          {Math.round(
                            (newStampFillColor === 'transparent' ? 0 : newStampFillOpacity) * 100
                          )}
                          %
                        </span>
                      </div>
                    </div>

                    {/* Text */}
                    <div className="space-y-1 pt-1.5 border-t border-slate-200">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-slate-700">Text Color</span>
                        <MsPaintColorPicker
                          label="Text Color"
                          value={newStampTextColor}
                          presets={STAMP_COLOR_PRESETS}
                          onChange={(c) => setNewStampTextColor(c)}
                        />
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-[11px] text-slate-600 w-24 shrink-0">Text Opacity</span>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.05}
                          value={newStampTextOpacity}
                          onChange={(e) => setNewStampTextOpacity(parseFloat(e.target.value))}
                          className="flex-1 accent-blue-600 h-1.5 cursor-pointer"
                        />
                        <span className="text-[11px] font-mono tabular-nums text-slate-800 w-10 text-right">
                          {Math.round(newStampTextOpacity * 100)}%
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-5 pt-0.5 text-xs text-slate-700">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newStampAutoShrink}
                        onChange={(e) => setNewStampAutoShrink(e.target.checked)}
                        className="accent-blue-600"
                      />
                      <span>Auto Shrink</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newStampAutoExpand}
                        onChange={(e) => setNewStampAutoExpand(e.target.checked)}
                        className="accent-blue-600"
                      />
                      <span>Auto Expand</span>
                    </label>
                  </div>

                  <TextStampSnapAimingSection
                    snapWritingLine={newStampSnapWritingLine}
                    snapBorders={newStampSnapBorders}
                    borderSnapAlign={newStampBorderSnapAlign}
                    borderHidden={
                      newStampBorderColor === 'transparent' || newStampBorderOpacity <= 0
                    }
                    borderAccentColor={newStampBorderColor}
                    onChangeSnapWritingLine={setNewStampSnapWritingLine}
                    onChangeSnapBorders={setNewStampSnapBorders}
                    onChangeBorderSnapAlign={setNewStampBorderSnapAlign}
                  />
                </div>
              )}

              {/* Interactive Snap Point Calibration Stage */}
              {(() => {
                if (addStampTab === 'symbols') {
                  return (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {/* Card 1: Line Snap Point */}
                      <div className="p-2.5 rounded-md border border-slate-200 bg-slate-50 flex flex-col gap-2">
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="text-[11px] font-semibold text-slate-800">
                              Line Snap Point
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                const defSnap = getDefaultAddStampSnap('symbols');
                                setNewStampCenterX(defSnap.centerX);
                                setNewStampWritingY(defSnap.writingY);
                                setNewStampSnapTouched(false);
                              }}
                              className="px-2 py-0.5 text-[10px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded shrink-0"
                            >
                              Reset Auto
                            </button>
                          </div>
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="text-[10px] text-slate-500 leading-tight">
                              Drag crosshair (default 50% X, 100% Y).
                            </div>
                            <span className="text-[10px] font-mono tabular-nums text-slate-600 bg-white px-1.5 py-0.5 rounded border border-slate-200 shrink-0">
                              X:{Math.round(newStampCenterX * 100)}% · Y:{Math.round(newStampWritingY * 100)}%
                            </span>
                          </div>
                        </div>

                        <div className="flex-1 flex items-center justify-center py-2">
                          <div
                            ref={addStampStageRef}
                            style={{
                              ...CHECKERBOARD_STYLE,
                              width: 96,
                              height: 96,
                            }}
                            onPointerDown={(e) => {
                              e.preventDefault();
                              addStampSnapDragRef.current = true;
                              e.currentTarget.setPointerCapture(e.pointerId);
                              updateAddStampSnapFromClientPos(e.clientX, e.clientY);
                            }}
                            onPointerMove={(e) => {
                              if (!addStampSnapDragRef.current) return;
                              updateAddStampSnapFromClientPos(e.clientX, e.clientY);
                            }}
                            onPointerUp={(e) => {
                              addStampSnapDragRef.current = false;
                              try {
                                e.currentTarget.releasePointerCapture(e.pointerId);
                              } catch {
                                // ignore
                              }
                            }}
                            className="relative rounded border border-slate-300 select-none flex items-center justify-center overflow-visible cursor-crosshair"
                            title="Click or drag anywhere on the symbol preview to set its line snap point"
                          >
                            {activeSymbolDef && (
                              <StampSymbolSvg
                                symbol={activeSymbolDef}
                                color={symColor}
                                opacity={symOpacity}
                                className="w-full h-full p-1 block pointer-events-none"
                              />
                            )}

                            {/* Vertical Center Snap Guide (Continuous) */}
                            <div
                              className="absolute top-0 bottom-0 w-px bg-cyan-500 pointer-events-none"
                              style={{ left: `${newStampCenterX * 100}%` }}
                            />
                            {/* Horizontal Baseline / Anchor Guide (Continuous) */}
                            <div
                              className="absolute left-0 right-0 h-px bg-blue-600 pointer-events-none"
                              style={{ top: `${newStampWritingY * 100}%` }}
                            />
                            {/* Draggable Crosshair Handle (Hollow Circle Indicator) */}
                            <div
                              className="absolute w-4 h-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-transparent border-2 border-blue-600 shadow-sm ring-1 ring-blue-500/30 pointer-events-none"
                              style={{
                                left: `${newStampCenterX * 100}%`,
                                top: `${newStampWritingY * 100}%`,
                              }}
                            />
                          </div>
                        </div>
                      </div>

                      {/* Card 2: Cell Center Point */}
                      <SymbolCellCenterStage
                        symbolDef={activeSymbolDef}
                        color={symColor}
                        opacity={symOpacity}
                        aspectRatio={1}
                        cellCenterOffsetX={newStampCellCenterX}
                        cellCenterOffsetY={newStampCellCenterY}
                        onChange={(nx, ny) => {
                          setNewStampCellCenterX(nx);
                          setNewStampCellCenterY(ny);
                        }}
                      />
                    </div>
                  );
                }

                const addAnchorDisabled = !newStampSnapWritingLine;
                return (
                  <div
                    className={`p-2.5 rounded-md border border-slate-200 bg-slate-50 space-y-2 ${
                      addAnchorDisabled ? 'opacity-60' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-[11px] font-semibold text-slate-800">
                          Snap Anchor Point (Drag Crosshair)
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {addAnchorDisabled
                            ? 'Enable "Snap Writing Line" above to adjust the text baseline anchor point.'
                            : 'Auto-defaults to centered font baseline (50% X, 68% Y).'}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-mono tabular-nums text-slate-600 bg-white px-1.5 py-0.5 rounded border border-slate-200">
                          X:{Math.round(newStampCenterX * 100)}% · Y:{Math.round(newStampWritingY * 100)}%
                        </span>
                        <button
                          type="button"
                          disabled={addAnchorDisabled}
                          onClick={() => {
                            const defSnap = getDefaultAddStampSnap('text');
                            setNewStampCenterX(defSnap.centerX);
                            setNewStampWritingY(defSnap.writingY);
                            setNewStampSnapTouched(false);
                          }}
                          className="px-2 py-0.5 text-[10px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          Reset Auto
                        </button>
                      </div>
                    </div>

                    <div className={`flex justify-center py-2 ${addAnchorDisabled ? 'pointer-events-none opacity-65' : ''}`}>
                      <div
                        ref={addStampStageRef}
                        style={{
                          ...CHECKERBOARD_STYLE,
                          width: Math.max(120, Math.min(240, (newStampText.trim().length || 8) * 12 + 34)),
                          height: 52,
                        }}
                        onPointerDown={(e) => {
                          if (addAnchorDisabled) return;
                          e.preventDefault();
                          addStampSnapDragRef.current = true;
                          e.currentTarget.setPointerCapture(e.pointerId);
                          updateAddStampSnapFromClientPos(e.clientX, e.clientY);
                        }}
                        onPointerMove={(e) => {
                          if (addAnchorDisabled || !addStampSnapDragRef.current) return;
                          updateAddStampSnapFromClientPos(e.clientX, e.clientY);
                        }}
                        onPointerUp={(e) => {
                          addStampSnapDragRef.current = false;
                          try {
                            e.currentTarget.releasePointerCapture(e.pointerId);
                          } catch {
                            // ignore
                          }
                        }}
                        className={`relative rounded border border-slate-300 select-none flex items-center justify-center overflow-visible ${
                          addAnchorDisabled ? 'cursor-not-allowed' : 'cursor-crosshair'
                        }`}
                        title={
                          addAnchorDisabled
                            ? 'Enable Snap Writing Line to adjust the anchor point'
                            : 'Click or drag anywhere on the stamp preview to set its snap point'
                        }
                      >
                        <div
                          className="w-full h-full flex items-center justify-center rounded px-2 font-bold tracking-wider uppercase pointer-events-none select-none truncate"
                          style={{
                            fontSize: 16,
                            borderStyle: 'solid',
                            borderWidth:
                              newStampBorderColor === 'transparent' || newStampBorderOpacity <= 0
                                ? 0
                                : 2,
                            borderColor: stampColorToRgba(
                              newStampBorderColor,
                              newStampBorderOpacity,
                              '#16A34A'
                            ),
                            backgroundColor: stampColorToRgba(
                              newStampFillColor,
                              newStampFillOpacity,
                              'transparent'
                            ),
                            color: stampColorToRgba(
                              newStampTextColor,
                              newStampTextOpacity,
                              '#16A34A'
                            ),
                          }}
                        >
                          {newStampText || 'APPROVED'}
                        </div>

                        {/* Vertical Center Snap Guide (Continuous) */}
                        <div
                          className="absolute top-0 bottom-0 w-px bg-cyan-500 pointer-events-none"
                          style={{ left: `${newStampCenterX * 100}%` }}
                        />
                        {/* Horizontal Baseline / Anchor Guide (Continuous) */}
                        <div
                          className="absolute left-0 right-0 h-px bg-blue-600 pointer-events-none"
                          style={{ top: `${newStampWritingY * 100}%` }}
                        />
                        {/* Draggable Crosshair Handle (Hollow Circle Indicator) */}
                        <div
                          className="absolute w-4 h-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-transparent border-2 border-blue-600 shadow-sm ring-1 ring-blue-500/30 pointer-events-none"
                          style={{
                            left: `${newStampCenterX * 100}%`,
                            top: `${newStampWritingY * 100}%`,
                          }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })()}

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setMode('list')}
                  className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSaveNewStamp}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                >
                  {addStampTab === 'symbols' ? 'Add & Place Symbol' : 'Add Stamp'}
                </button>
              </div>
            </div>
          )}

          {/* =============================================================== */}
          {/* VIEW 4: ADD SIGNATURE — METHOD CHOOSER                          */}
          {/* =============================================================== */}
          {mode === 'sig-pick' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_1.4fr] gap-3 items-stretch">
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setHasDrawnInk(false);
                      setMode('sig-draw');
                    }}
                    className="flex-1 flex items-center gap-2.5 px-3 py-2 rounded-lg border border-slate-200 bg-slate-100/80 hover:bg-slate-100 hover:border-slate-300 text-left transition-colors grayscale opacity-75 hover:opacity-95"
                  >
                    <span className="w-7 h-7 rounded-full bg-slate-200 text-slate-600 flex items-center justify-center shrink-0">
                      <PenTool className="w-3.5 h-3.5" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-700 leading-tight">
                        Draw Signature
                      </div>
                      <div className="text-[10px] text-slate-500 truncate">
                        Sign with mouse or touch
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setMode('sig-type')}
                    className="flex-1 flex items-center gap-2.5 px-3 py-2 rounded-lg border border-slate-200 bg-slate-100/80 hover:bg-slate-100 hover:border-slate-300 text-left transition-colors grayscale opacity-75 hover:opacity-95"
                  >
                    <span className="w-7 h-7 rounded-full bg-slate-200 text-slate-600 flex items-center justify-center shrink-0">
                      <Type className="w-3.5 h-3.5" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-700 leading-tight">
                        Type Signature
                      </div>
                      <div className="text-[10px] text-slate-500 truncate">
                        Pick from script fonts
                      </div>
                    </div>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setPicError(null);
                    setPicPreviewFullscreen(false);
                    setMode('sig-picture');
                  }}
                  className="group flex flex-col items-center justify-center gap-2 p-5 rounded-xl border-2 border-blue-300 bg-sky-50/40 hover:bg-blue-700 hover:border-blue-800 hover:shadow-lg text-center transition-all shadow-sm ring-1 ring-blue-200/70 hover:ring-blue-500 relative overflow-hidden"
                >
                  <span className="absolute top-2 right-2 px-2 py-0.5 rounded bg-blue-500 group-hover:bg-blue-900 text-white text-[9px] font-bold uppercase tracking-wider shadow-xs transition-colors">
                    Best Option
                  </span>
                  <span className="w-11 h-11 rounded-full bg-blue-500 group-hover:bg-white text-white group-hover:text-blue-700 flex items-center justify-center shadow-sm ring-4 ring-blue-100 group-hover:ring-blue-500/40 transition-colors">
                    <ImageIcon className="w-5 h-5" />
                  </span>
                  <span className="text-sm font-bold text-slate-900 group-hover:text-white transition-colors">
                    Picture of Signature
                  </span>
                  <span className="text-[11px] text-blue-700 group-hover:text-blue-100 font-medium leading-snug max-w-[210px] transition-colors">
                    Import a photo or scan of your handwritten ink &amp; automatically clean the paper background
                  </span>
                </button>
              </div>

              <div className="flex justify-end items-center pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setMode('list')}
                  className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md"
                >
                  Back
                </button>
              </div>
            </div>
          )}

          {/* =============================================================== */}
          {/* VIEW 5: DRAW SIGNATURE                                          */}
          {/* =============================================================== */}
          {mode === 'sig-draw' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="text-slate-600 font-medium">Ink:</span>
                  {INK_COLORS.map((col) => (
                    <button
                      key={col}
                      type="button"
                      onClick={() => setDrawInkColor(col)}
                      className={`w-5 h-5 rounded-full border ${
                        drawInkColor === col
                          ? 'ring-2 ring-blue-500 ring-offset-1'
                          : 'border-slate-300'
                      }`}
                      style={{ backgroundColor: col }}
                    />
                  ))}
                  <span className="text-slate-300 mx-1">|</span>
                  <span className="text-slate-600 font-medium">Pen:</span>
                  <input
                    type="range"
                    min={1.5}
                    max={6}
                    step={0.5}
                    value={drawStrokeWidth}
                    onChange={(e) => setDrawStrokeWidth(parseFloat(e.target.value))}
                    className="w-20 accent-blue-600"
                  />
                </div>
                <button
                  type="button"
                  onClick={clearDrawPad}
                  className="flex items-center gap-1 px-2 py-1 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded"
                >
                  <Eraser className="w-3.5 h-3.5" />
                  <span>Clear Pad</span>
                </button>
              </div>

              <canvas
                ref={drawCanvasRef}
                width={960}
                height={320}
                onPointerDown={handleDrawDown}
                onPointerMove={handleDrawMove}
                onPointerUp={handleDrawUp}
                className="w-full h-[160px] border border-dashed border-slate-300 rounded-md bg-white cursor-crosshair touch-none shadow-inner"
              />

              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-slate-700">Signature Label</span>
                <input
                  type="text"
                  value={drawName}
                  onChange={(e) => setDrawName(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                />
              </label>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setMode('sig-pick')}
                  className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md"
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={!hasDrawnInk}
                  onClick={proceedFromDraw}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 rounded-md"
                >
                  Next: Align on Line
                </button>
              </div>
            </div>
          )}

          {/* =============================================================== */}
          {/* VIEW 6: TYPE SIGNATURE (EXPANDED FONT OPTIONS)                  */}
          {/* =============================================================== */}
          {mode === 'sig-type' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <input
                  type="text"
                  value={typedName}
                  onChange={(e) => setTypedName(e.target.value)}
                  placeholder="Type your signature name..."
                  className="flex-1 min-w-[200px] px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-blue-500"
                />
                <div className="flex items-center gap-1.5">
                  <span className="text-xs text-slate-500">Ink:</span>
                  {INK_COLORS.map((col) => (
                    <button
                      key={col}
                      type="button"
                      onClick={() => setTypedInkColor(col)}
                      className={`w-5 h-5 rounded-full border ${
                        typedInkColor === col
                          ? 'ring-2 ring-blue-500 ring-offset-1'
                          : 'border-slate-300'
                      }`}
                      style={{ backgroundColor: col }}
                    />
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-64 overflow-y-auto p-0.5">
                {SIGNATURE_FONTS.map((f) => {
                  const selected = typedFontId === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setTypedFontId(f.id)}
                      className={`p-2.5 rounded-md border text-left transition-all ${
                        selected
                          ? 'border-blue-600 bg-blue-50/60 ring-1 ring-blue-500'
                          : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between text-[10px] text-slate-500 mb-1">
                        <span className="font-semibold text-slate-700">{f.label}</span>
                        <span>{f.category}</span>
                      </div>
                      <div
                        className="h-10 flex items-center justify-center text-2xl truncate px-1"
                        style={{ fontFamily: f.cssFamily, color: typedInkColor }}
                      >
                        {typedName.trim() || 'Alex Mercer'}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setMode('sig-pick')}
                  className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md"
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={!typedName.trim()}
                  onClick={proceedFromType}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 rounded-md"
                >
                  Next: Align on Line
                </button>
              </div>
            </div>
          )}

          {/* =============================================================== */}
          {/* VIEW 7: PICTURE OF SIGNATURE (IMPORT + BACKGROUND CLEANUP)      */}
          {/* =============================================================== */}
          {mode === 'sig-picture' && (
            <div className="space-y-3">
              <input
                ref={picInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleImportPictureFile(file);
                  e.target.value = '';
                }}
              />

              {!picPreviewUrl ? (
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setPicDragOver(true);
                  }}
                  onDragLeave={() => setPicDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setPicDragOver(false);
                    const file = e.dataTransfer.files?.[0];
                    if (file) handleImportPictureFile(file);
                  }}
                  className={`flex flex-col items-center justify-center gap-3 p-10 rounded-lg border-2 border-dashed transition-colors ${
                    picDragOver
                      ? 'border-blue-500 bg-blue-50'
                      : 'border-slate-300 bg-slate-50 hover:bg-slate-100/70'
                  }`}
                >
                  <span className="w-12 h-12 rounded-full bg-white border border-slate-200 shadow-xs flex items-center justify-center text-blue-600">
                    <Upload className="w-5 h-5" />
                  </span>
                  <div className="text-center space-y-1">
                    <p className="text-xs font-semibold text-slate-800">
                      Drag &amp; drop a photo or scan of your signature here
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Paper background is stripped locally while keeping your original ink color &amp; texture.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => picInputRef.current?.click()}
                    className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shadow-xs"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Import Picture</span>
                  </button>
                  {picError && <p className="text-xs text-red-600">{picError}</p>}
                </div>
              ) : (
                <div
                  style={
                    picPreviewFullscreen
                      ? { zIndex: OVERLAY_TIER_Z.LOCAL_SUB_OVERLAY }
                      : undefined
                  }
                  className={
                    picPreviewFullscreen
                      ? 'fixed inset-3 bg-white rounded-lg border border-slate-300 shadow-2xl flex flex-col p-3.5 gap-2.5'
                      : 'space-y-3'
                  }
                >
                  {/* Top Bar: Preview Background, Custom Zoom, Auto-Crop, Fullscreen Preview & Replace Photo */}
                  <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="text-slate-600 font-medium">Preview Background:</span>
                      <div className="inline-flex items-center">
                        <button
                          type="button"
                          onClick={() => setPicBgMode('lime')}
                          className={`flex items-center gap-1.5 px-2 py-1 rounded-l text-[11px] font-medium border transition-colors ${
                            picBgMode === 'lime'
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          <span
                            className="w-2.5 h-2.5 rounded-xs border border-black/20 shrink-0"
                            style={{ backgroundColor: picCustomBgColor }}
                          />
                          <span>Color</span>
                        </button>
                        <input
                          type="color"
                          value={picCustomBgColor}
                          onChange={(e) => {
                            setPicCustomBgColor(e.target.value);
                            setPicBgMode('lime');
                          }}
                          title="Choose custom preview background color"
                          className="w-6 h-[26px] p-0.5 bg-white border border-l-0 border-slate-300 rounded-r cursor-pointer"
                        />
                      </div>
                      {(
                        [
                          { id: 'checker', label: 'Transparent Grid' },
                          { id: 'white', label: 'Plain White' },
                        ] as const
                      ).map((bg) => (
                        <button
                          key={bg.id}
                          type="button"
                          onClick={() => setPicBgMode(bg.id)}
                          className={`px-2 py-1 rounded text-[11px] font-medium border transition-colors ${
                            picBgMode === bg.id
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          {bg.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <div className="flex items-center border border-slate-300 rounded bg-white overflow-hidden">
                        <button
                          type="button"
                          onClick={() =>
                            setPicCustomZoom((prev) =>
                              Math.max(
                                0.25,
                                Math.round(
                                  ((prev ?? picPreviewTransform.activeScale) / 1.2) * 100
                                ) / 100
                              )
                            )
                          }
                          title="Zoom out preview (Ctrl + Scroll)"
                          className="px-1.5 py-1 text-slate-600 hover:bg-slate-100"
                        >
                          <ZoomOut className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            pendingCenterCropRef.current = true;
                            setPicCustomZoom(null);
                          }}
                          title="Reset to dynamic auto-zoom fit"
                          className={`px-2 py-1 text-[10px] font-mono border-x border-slate-200 ${
                            picCustomZoom === null
                              ? 'bg-blue-50 text-blue-700 font-semibold'
                              : 'text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {picCustomZoom === null
                            ? `Auto (${Math.round(picPreviewTransform.activeScale * 100)}%)`
                            : `${Math.round(picCustomZoom * 100)}%`}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setPicCustomZoom((prev) =>
                              Math.min(
                                20,
                                Math.round(
                                  (prev ?? picPreviewTransform.activeScale) * 1.2 * 100
                                ) / 100
                              )
                            )
                          }
                          title="Zoom in preview (Ctrl + Scroll)"
                          className="px-1.5 py-1 text-slate-600 hover:bg-slate-100"
                        >
                          <ZoomIn className="w-3 h-3" />
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setPicUserAdjustedCrop(false);
                          pendingCenterCropRef.current = true;
                          setPicCrop(picAutoCrop);
                        }}
                        className="flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50"
                      >
                        <Crop className="w-3 h-3" />
                        <span>Auto-Crop</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setPicPreviewFullscreen((v) => !v)}
                        title={
                          picPreviewFullscreen
                            ? 'Exit fullscreen preview (Esc)'
                            : 'Fullscreen preview window'
                        }
                        className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border ${
                          picPreviewFullscreen
                            ? 'bg-slate-800 text-white border-slate-800 hover:bg-slate-700'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {picPreviewFullscreen ? (
                          <Minimize2 className="w-3 h-3" />
                        ) : (
                          <Maximize2 className="w-3 h-3" />
                        )}
                        <span>{picPreviewFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}</span>
                      </button>

                      {!picPreviewFullscreen && (
                        <button
                          type="button"
                          onClick={() => picInputRef.current?.click()}
                          className="flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded hover:bg-blue-100"
                        >
                          <Upload className="w-3 h-3" />
                          <span>Import New</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Preview Viewport (Scrollable in all directions, hand-draggable, smooth Ctrl+Scroll zoom) */}
                  <div
                    ref={picViewportRef}
                    onScroll={() => setPicScrollTick((t) => t + 1)}
                    onPointerDown={handlePicViewportPointerDown}
                    onPointerMove={handlePicViewportPointerMove}
                    onPointerUp={handlePicViewportPointerUp}
                    onPointerCancel={handlePicViewportPointerUp}
                    className={`relative w-full bg-slate-100 border border-slate-200 rounded-md overflow-auto select-none touch-none ${
                      picPanning ? 'cursor-grabbing' : 'cursor-grab'
                    } ${picPreviewFullscreen ? 'flex-1 min-h-[240px]' : 'h-[250px]'}`}
                  >
                    <div className="min-w-full min-h-full w-max h-max flex items-center justify-center p-4">
                      <div
                        ref={picStageRef}
                        style={{
                          width: picPreviewTransform.stageW,
                          height: picPreviewTransform.stageH,
                          backgroundColor:
                            picBgMode === 'lime'
                              ? picCustomBgColor
                              : picBgMode === 'white'
                              ? '#FFFFFF'
                              : '#FFFFFF',
                          backgroundImage:
                            picBgMode === 'checker'
                              ? 'linear-gradient(45deg, #E2E8F0 25%, transparent 25%), linear-gradient(-45deg, #E2E8F0 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #E2E8F0 75%), linear-gradient(-45deg, transparent 75%, #E2E8F0 75%)'
                              : undefined,
                          backgroundSize: picBgMode === 'checker' ? '16px 16px' : undefined,
                          backgroundPosition:
                            picBgMode === 'checker' ? '0 0, 0 8px, 8px -8px, -8px 0px' : undefined,
                        }}
                        className="relative shrink-0 select-none border border-slate-300 shadow-xs overflow-hidden"
                      >
                        <img
                          src={picPreviewUrl}
                          alt="Signature cleanup preview"
                          draggable={false}
                          className="w-full h-full object-fill pointer-events-none block"
                        />

                        {picHdOverlay && (
                          <img
                            src={picHdOverlay.dataUrl}
                            alt=""
                            draggable={false}
                            style={{
                              left: `${picHdOverlay.normRect.left * 100}%`,
                              top: `${picHdOverlay.normRect.top * 100}%`,
                              width: `${(picHdOverlay.normRect.right - picHdOverlay.normRect.left) * 100}%`,
                              height: `${(picHdOverlay.normRect.bottom - picHdOverlay.normRect.top) * 100}%`,
                            }}
                            className="absolute object-fill pointer-events-none block"
                          />
                        )}

                        {/* Dimmed Outside-Crop Masks */}
                        <div
                          className="absolute left-0 right-0 top-0 bg-slate-900/40 pointer-events-none"
                          style={{ height: `${picCrop.top * 100}%` }}
                        />
                        <div
                          className="absolute left-0 right-0 bottom-0 bg-slate-900/40 pointer-events-none"
                          style={{ height: `${(1 - picCrop.bottom) * 100}%` }}
                        />
                        <div
                          className="absolute left-0 bg-slate-900/40 pointer-events-none"
                          style={{
                            top: `${picCrop.top * 100}%`,
                            bottom: `${(1 - picCrop.bottom) * 100}%`,
                            width: `${picCrop.left * 100}%`,
                          }}
                        />
                        <div
                          className="absolute right-0 bg-slate-900/40 pointer-events-none"
                          style={{
                            top: `${picCrop.top * 100}%`,
                            bottom: `${(1 - picCrop.bottom) * 100}%`,
                            width: `${(1 - picCrop.right) * 100}%`,
                          }}
                        />

                        {/* Crop Box + 4-Direction Adjustable Handles */}
                        <div
                          style={{
                            left: `${picCrop.left * 100}%`,
                            top: `${picCrop.top * 100}%`,
                            width: `${(picCrop.right - picCrop.left) * 100}%`,
                            height: `${(picCrop.bottom - picCrop.top) * 100}%`,
                          }}
                          className="absolute border border-blue-500 shadow-[0_0_0_1px_rgba(255,255,255,0.6)] pointer-events-none"
                        >
                          <div
                            onPointerDown={(e) => handleCropHandleDown('top', e)}
                            title="Drag to adjust top crop"
                            className="absolute left-1/2 -top-1.5 -translate-x-1/2 w-7 h-2.5 rounded-sm bg-blue-600 border border-white cursor-ns-resize pointer-events-auto"
                          />
                          <div
                            onPointerDown={(e) => handleCropHandleDown('bottom', e)}
                            title="Drag to adjust bottom crop"
                            className="absolute left-1/2 -bottom-1.5 -translate-x-1/2 w-7 h-2.5 rounded-sm bg-blue-600 border border-white cursor-ns-resize pointer-events-auto"
                          />
                          <div
                            onPointerDown={(e) => handleCropHandleDown('left', e)}
                            title="Drag to adjust left crop"
                            className="absolute top-1/2 -left-1.5 -translate-y-1/2 w-2.5 h-7 rounded-sm bg-blue-600 border border-white cursor-ew-resize pointer-events-auto"
                          />
                          <div
                            onPointerDown={(e) => handleCropHandleDown('right', e)}
                            title="Drag to adjust right crop"
                            className="absolute top-1/2 -right-1.5 -translate-y-1/2 w-2.5 h-7 rounded-sm bg-blue-600 border border-white cursor-ew-resize pointer-events-auto"
                          />
                          <div
                            onPointerDown={(e) => handleCropHandleDown('nw', e)}
                            className="absolute -left-1.5 -top-1.5 w-3 h-3 rounded-xs bg-blue-700 border border-white cursor-nwse-resize pointer-events-auto"
                          />
                          <div
                            onPointerDown={(e) => handleCropHandleDown('ne', e)}
                            className="absolute -right-1.5 -top-1.5 w-3 h-3 rounded-xs bg-blue-700 border border-white cursor-nesw-resize pointer-events-auto"
                          />
                          <div
                            onPointerDown={(e) => handleCropHandleDown('sw', e)}
                            className="absolute -left-1.5 -bottom-1.5 w-3 h-3 rounded-xs bg-blue-700 border border-white cursor-nesw-resize pointer-events-auto"
                          />
                          <div
                            onPointerDown={(e) => handleCropHandleDown('se', e)}
                            className="absolute -right-1.5 -bottom-1.5 w-3 h-3 rounded-xs bg-blue-700 border border-white cursor-nwse-resize pointer-events-auto"
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Cleanup Slider & Controls */}
                  <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 space-y-2.5 shrink-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-800 whitespace-nowrap">
                        Cleanup Sensitivity
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={1}
                        value={picSensitivity}
                        onChange={(e) => setPicSensitivity(Number(e.target.value))}
                        className="flex-1 accent-blue-600"
                      />
                      <span className="font-mono text-xs font-semibold text-blue-700 w-8 text-right tabular-nums">
                        {picSensitivity}
                      </span>
                      <button
                        type="button"
                        onClick={() => setPicSensitivity(50)}
                        title="Reset Cleanup Sensitivity to 50"
                        className="px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:text-slate-900 bg-white border border-slate-300 rounded hover:bg-slate-100 shrink-0"
                      >
                        Reset 50
                      </button>
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-slate-500 -mt-1.5">
                      <span>0 · Gentle (keeps faint pen lines)</span>
                      <span>50 · Balanced</span>
                      <span>100 · Aggressive (strips shadows)</span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/80 text-xs">
                      <label className="flex items-center gap-1.5 cursor-pointer text-slate-700">
                        <input
                          type="checkbox"
                          checked={picInverted}
                          onChange={(e) => setPicInverted(e.target.checked)}
                          className="accent-blue-600"
                        />
                        <span>Invert background/ink detection</span>
                      </label>

                      <div className="flex items-center gap-1.5 text-[11px] text-slate-600">
                        <span>Detected Background Color:</span>
                        <span
                          className="inline-block w-4 h-4 rounded border border-slate-300"
                          style={{
                            backgroundColor: `rgb(${picDetectedBg.r}, ${picDetectedBg.g}, ${picDetectedBg.b})`,
                          }}
                          title={`rgb(${picDetectedBg.r}, ${picDetectedBg.g}, ${picDetectedBg.b})`}
                        />
                        {picIsDarkBg && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-white text-[10px]">
                            Dark Paper Auto-Detected
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    setPicPreviewFullscreen(false);
                    setMode('sig-pick');
                  }}
                  className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md"
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={!picPreviewUrl}
                  onClick={proceedFromPicture}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 rounded-md"
                >
                  Next: Align on Line
                </button>
              </div>
            </div>
          )}

          {/* =============================================================== */}
          {/* VIEW 8: STEP 2 — WRITING LINE & CENTER ALIGNMENT CALIBRATION    */}
          {/* =============================================================== */}
          {mode === 'sig-calibrate' && calDraft && (() => {
            const box = getCalibrationSigBox(calDraft);
            const scaledStageW = Math.round(STAGE_W * calZoom);
            const scaledStageH = Math.round(STAGE_H * calZoom);
            return (
              <div className="space-y-3">
                <div className="px-3 py-2 rounded-md bg-blue-50 border border-blue-200 text-xs text-blue-950 leading-snug space-y-1">
                  <div>
                    Position your signature so it is centered horizontally on the dotted gray vertical center line and resting cleanly on the solid horizontal writing line.
                  </div>
                  <div className="text-[11px] text-blue-800">
                    Use <strong>Arrow Keys</strong> (Shift = 5×) to nudge, or <strong>Ctrl + Scroll</strong> to zoom. When placing on a PDF, hold <strong>Ctrl</strong> to turn off snapping and hold <strong>Shift</strong> to toggle auto-fit.
                  </div>
                </div>

                {/* Zoom & Nudge Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] font-medium text-slate-600">Nudge step:</span>
                    <input
                      type="number"
                      min={0.25}
                      max={50}
                      step={0.5}
                      value={calNudgeStepPx}
                      onChange={(e) => {
                        const parsed = parseFloat(e.target.value);
                        if (Number.isFinite(parsed) && parsed >= 0.25 && parsed <= 50) {
                          setCalNudgeStepPx(parsed);
                          saveCalNudgeStepPx(parsed);
                        }
                      }}
                      className="w-14 px-1.5 py-0.5 text-[11px] font-mono border border-slate-300 rounded bg-white text-center"
                    />
                    <span className="text-[10px] text-slate-500">px</span>
                    {([0.5, 1, 2, 5] as const).map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => {
                          setCalNudgeStepPx(preset);
                          saveCalNudgeStepPx(preset);
                        }}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                          calNudgeStepPx === preset
                            ? 'bg-blue-50 border-blue-400 text-blue-700 font-semibold'
                            : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center border border-slate-300 rounded bg-white overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setCalZoom((z) => Math.max(0.5, Math.round((z / 1.2) * 100) / 100))}
                      title="Zoom out calibration (Ctrl + Scroll)"
                      className="px-1.5 py-1 text-slate-600 hover:bg-slate-100"
                    >
                      <ZoomOut className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setCalZoom(1)}
                      title="Reset calibration zoom to 100%"
                      className="px-2 py-1 text-[10px] font-mono border-x border-slate-200 text-slate-700 hover:bg-slate-50 min-w-[44px]"
                    >
                      {Math.round(calZoom * 100)}%
                    </button>
                    <button
                      type="button"
                      onClick={() => setCalZoom((z) => Math.min(8, Math.round(z * 1.2 * 100) / 100))}
                      title="Zoom in calibration (Ctrl + Scroll)"
                      className="px-1.5 py-1 text-slate-600 hover:bg-slate-100"
                    >
                      <ZoomIn className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {/* Calibration Viewport (Scrollable + Ctrl+Scroll Zoomable Stage) */}
                <div
                  ref={calViewportRef}
                  className="w-full h-[230px] border border-slate-300 rounded-md shadow-inner overflow-auto bg-slate-100 select-none"
                >
                  <div className="min-w-full min-h-full w-max h-max flex items-center justify-center p-2">
                    <div
                      ref={calStageRef}
                      onPointerDown={handleCalPointerDown}
                      onPointerMove={handleCalPointerMove}
                      onPointerUp={handleCalPointerUp}
                      onPointerCancel={handleCalPointerUp}
                      style={{ width: scaledStageW, height: scaledStageH }}
                      className={`relative bg-white border border-slate-200 shadow-xs shrink-0 select-none touch-none ${
                        lockCenter && lockWritingLine ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
                      }`}
                    >
                      {/* Guides SVG */}
                      <svg
                        width={scaledStageW}
                        height={scaledStageH}
                        viewBox={`0 0 ${STAGE_W} ${STAGE_H}`}
                        className="absolute inset-0 pointer-events-none"
                      >
                        {/* Thin, small-dots dotted gray vertical center line */}
                        <line
                          x1={STAGE_CENTER_X}
                          y1={0}
                          x2={STAGE_CENTER_X}
                          y2={STAGE_H}
                          stroke="#94A3B8"
                          strokeWidth={1 / Math.max(0.5, calZoom)}
                          strokeDasharray={`${1.5 / Math.max(0.5, calZoom)} ${3 / Math.max(0.5, calZoom)}`}
                          strokeLinecap="round"
                        />
                        {/* 12pt font underscore reference line (baseline sits cleanly on STAGE_LINE_TOP_Y) */}
                        <text
                          x={STAGE_CENTER_X}
                          y={STAGE_LINE_TOP_Y}
                          textAnchor="middle"
                          fill="#475569"
                          fontSize={16}
                          fontFamily="Helvetica, Arial, sans-serif"
                        >
                          ________________________________________
                        </text>
                        {/* Writing line indicator aligned with underscore baseline */}
                        <line
                          x1={16}
                          y1={STAGE_LINE_TOP_Y}
                          x2={STAGE_W - 16}
                          y2={STAGE_LINE_TOP_Y}
                          stroke="#0284C7"
                          strokeWidth={1 / Math.max(0.5, calZoom)}
                          strokeDasharray={`${3.5 / Math.max(0.5, calZoom)} ${2.5 / Math.max(0.5, calZoom)}`}
                        />
                        {/* Explicit Reference Label */}
                        <text
                          x={20}
                          y={STAGE_LINE_TOP_Y + 18}
                          fill="#0284C7"
                          fontSize={9}
                          fontWeight="600"
                          fontFamily="system-ui, -apple-system, sans-serif"
                        >
                          Writing Line (12pt Underscore Baseline)
                        </text>
                      </svg>

                      {/* Draggable Signature Image */}
                      <img
                        src={calDraft.imageDataUrl}
                        alt="Calibrate signature placement"
                        draggable={false}
                        style={{
                          left: box.left * calZoom,
                          top: box.top * calZoom,
                          width: box.width * calZoom,
                          height: box.height * calZoom,
                        }}
                        className="absolute pointer-events-none object-fill outline-1 outline-dashed outline-blue-300/70"
                      />
                    </div>
                  </div>
                </div>

                {/* Lock Controls & Auto-Fit Toggles */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 p-2.5 rounded-md bg-slate-50 border border-slate-200 text-xs">
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-slate-700">Axis Locks</div>
                    <label className="flex items-center gap-2 cursor-pointer text-slate-700">
                      <input
                        type="checkbox"
                        checked={lockCenter}
                        onChange={(e) => setLockCenter(e.target.checked)}
                        className="accent-blue-600"
                      />
                      {lockCenter ? (
                        <Lock className="w-3.5 h-3.5 text-amber-600" />
                      ) : (
                        <Unlock className="w-3.5 h-3.5 text-slate-400" />
                      )}
                      <span>Lock Center (horizontal)</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-slate-700">
                      <input
                        type="checkbox"
                        checked={lockWritingLine}
                        onChange={(e) => setLockWritingLine(e.target.checked)}
                        className="accent-blue-600"
                      />
                      {lockWritingLine ? (
                        <Lock className="w-3.5 h-3.5 text-amber-600" />
                      ) : (
                        <Unlock className="w-3.5 h-3.5 text-slate-400" />
                      )}
                      <span>Lock Writing Line (vertical)</span>
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setCalDraft({
                          ...calDraft,
                          centerOffsetX: 0.5,
                          writingLineOffsetY: 0.85,
                        })
                      }
                      className="flex items-center gap-1 text-[11px] text-blue-600 hover:underline pt-0.5"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Reset Center &amp; Baseline</span>
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-slate-700">
                      Per-Signature Auto Fit
                    </div>
                    <label className="flex items-center gap-2 cursor-pointer text-slate-700">
                      <input
                        type="checkbox"
                        checked={calDraft.autoShrink}
                        onChange={(e) =>
                          setCalDraft({ ...calDraft, autoShrink: e.target.checked })
                        }
                        className="accent-blue-600"
                      />
                      <span>Auto Shrink to fit line &amp; avoid overlaps (Default ON)</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-slate-700">
                      <input
                        type="checkbox"
                        checked={calDraft.autoExpand}
                        onChange={(e) =>
                          setCalDraft({ ...calDraft, autoExpand: e.target.checked })
                        }
                        className="accent-blue-600"
                      />
                      <span>Auto Expand to fill available line space (Default OFF)</span>
                    </label>
                  </div>
                </div>

                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold text-slate-700">Signature Name</span>
                  <input
                    type="text"
                    value={calDraft.label}
                    onChange={(e) => setCalDraft({ ...calDraft, label: e.target.value })}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                  />
                </label>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setMode(calDraft.backMode)}
                    className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveCalibratedSignature}
                    className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Save Signature</span>
                  </button>
                </div>
              </div>
            );
          })()}
        </div>
      </div>
        </div>
      )}
    </OverlayPortal>
  );
};
