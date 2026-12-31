import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Lock,
  Palette,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  AnnotationStyle,
  FormBorderStyle,
  FormatPreset,
  LineCapAlign,
  LineCapStyle,
  LineStyle,
  StyleOverrideKey,
  TextAlignment,
  TextListType,
  TextScriptMode,
  TextVerticalAlign,
  ToolId,
} from '../types/pdf';
import {
  DEFAULT_STYLE,
  FONT_FAMILY_OPTIONS,
  FONT_SIZE_OPTIONS,
  LINE_CAP_OPTIONS,
  LINE_STYLE_OPTIONS,
  LINE_THICKNESS_OPTIONS,
  PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS,
  formatFontFamilyDisplayLabel,
  formatToolOrTypeLabel,
  generatePresetAutoName,
  getAvailableStyleDescriptorsForTool,
  isFormFieldType,
  isStandardPdfFontFamily,
  isTextOrMarkColorCapable,
  normalizeToStandardPdfFontFamily,
  resolveAnnotationCssFontFamily,
} from '../utils/styleCapabilities';
import { PresetShapePreview } from './PresetShapePreview';
import { InlineEditableNumber, formatTrimmedNumber } from './InlineEditableNumber';
import { OverlayPortal } from '../utils/uiStacking';
import { useDraggableModalWindow } from '../hooks/useDraggableModalWindow';
import { ModalResizeHandles } from '../hooks/useModalResize';
import { UiSnapTouchSeams } from './UiSnapSeamOverlay';

interface FormatPresetModalProps {
  presets: FormatPreset[];
  activePresetId: string | null;
  initialPresetRequest?: { id: string; nonce: number };
  hasSelection?: boolean;
  activeTool: ToolId | null;
  initialSection?: 'border' | 'fill' | 'text';
  allowBorder?: boolean;
  allowFill?: boolean;
  allowTextColor?: boolean;
  currentStyle: AnnotationStyle;
  onSelectPreset: (presetId: string) => void;
  onUpdatePreset: (presetId: string, patch: Partial<FormatPreset>) => void;
  onAddPreset: (newPreset: FormatPreset) => string | void;
  onDeletePreset: (presetId: string) => void;
  onApplyColorsToCurrent: (patch: Partial<AnnotationStyle>) => void;
  onClose: () => void;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function hslToHex(h: number, s: number, l: number): string {
  const sNorm = clamp(s, 0, 100) / 100;
  const lNorm = clamp(l, 0, 100) / 100;
  const c = (1 - Math.abs(2 * lNorm - 1)) * sNorm;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = lNorm - c / 2;

  let r = 0;
  let g = 0;
  let b = 0;
  if (h >= 0 && h < 60) {
    r = c;
    g = x;
  } else if (h >= 60 && h < 120) {
    r = x;
    g = c;
  } else if (h >= 120 && h < 180) {
    g = c;
    b = x;
  } else if (h >= 180 && h < 240) {
    g = x;
    b = c;
  } else if (h >= 240 && h < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }

  const toHex = (v: number) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();

  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    return { h: 220, s: 85, l: 53 };
  }
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;

  if (d === 0) {
    return { h: 0, s: 0, l: Math.round(l * 100) };
  }

  const s = d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (max === r) {
    h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  } else if (max === g) {
    h = ((b - r) / d + 2) * 60;
  } else {
    h = ((r - g) / d + 4) * 60;
  }

  return {
    h: Math.round(clamp(h, 0, 359)),
    s: Math.round(clamp(s * 100, 0, 100)),
    l: Math.round(clamp(l * 100, 0, 100)),
  };
}

function hexToRgbTuple(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    return { r: 37, g: 99, b: 235 };
  }
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
  };
}

function rgbTupleToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0').toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

const SWATCH_GRID = [
  '#0F172A',
  '#475569',
  '#DC2626',
  '#EA580C',
  '#D97706',
  '#16A34A',
  '#0891B2',
  '#2563EB',
  '#7C3AED',
  '#DB2777',
  '#FFFFFF',
  '#FEE2E2',
  '#FFEDD5',
  '#FFF300',
  '#DCFCE7',
  '#CFFAFE',
  '#DBEAFE',
  '#EDE9FE',
  '#FCE7F3',
  '#E2E8F0',
];

const PADDING_PT_PRESET_OPTIONS = [0, 2, 4, 6, 8];
const LINE_HEIGHT_PRESET_OPTIONS = [1, 1.15, 1.25, 1.5, 1.75, 2, 2.5];

const NumericPresetOverrideInput: React.FC<{
  value: number;
  min: number;
  max: number;
  unit: 'pt' | 'x';
  presets: number[];
  zeroLabel?: string;
  ariaLabel: string;
  title?: string;
  disabled?: boolean;
  onChange: (nextVal: number) => void;
}> = ({
  value,
  min,
  max,
  unit,
  presets,
  zeroLabel,
  ariaLabel,
  title,
  disabled = false,
  onChange,
}) => {
  const safeValue = Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : min;
  const [draft, setDraft] = useState<string>(() => formatTrimmedNumber(safeValue));
  const [focused, setFocused] = useState(false);
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{
    left: number;
    top: number;
    minWidth: number;
    maxHeight: number;
  } | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const cancelBlurRef = useRef(false);
  const dropdownPortalId = `numeric-override-dropdown-${useId()}`;

  useEffect(() => {
    if (!focused) {
      setDraft(formatTrimmedNumber(safeValue));
    }
  }, [safeValue, focused]);

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open]);

  const updateMenuPos = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const estimatedHeight = Math.min(224, presets.length * 24 + 8);
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const openUpward = spaceBelow < Math.min(estimatedHeight, 140) && spaceAbove > spaceBelow;
    const maxHeight = Math.max(
      80,
      Math.min(224, Math.floor(openUpward ? spaceAbove : spaceBelow))
    );
    const minWidth = Math.max(92, Math.round(rect.width));
    const left = Math.max(8, Math.min(rect.right - minWidth, window.innerWidth - minWidth - 8));
    const top = openUpward
      ? Math.max(8, rect.top - Math.min(estimatedHeight, maxHeight) - 2)
      : rect.bottom + 2;
    setMenuPos({ left, top, minWidth, maxHeight });
  }, [presets.length]);

  useLayoutEffect(() => {
    if (!open) {
      setMenuPos(null);
      return;
    }
    updateMenuPos();
  }, [open, updateMenuPos]);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wrapRef.current?.contains(target) || dropdownRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onScrollOrResize = (e: Event) => {
      if (dropdownRef.current && e.target instanceof Node && dropdownRef.current.contains(e.target)) {
        return;
      }
      updateMenuPos();
    };
    window.addEventListener('mousedown', onDocDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      window.removeEventListener('mousedown', onDocDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [open, updateMenuPos]);

  const commit = (raw: string) => {
    if (disabled) return;
    const cleaned = raw.trim().replace(/\s*(?:pt|x)$/i, '').trim();
    const parsed = cleaned === '' ? NaN : Number(cleaned);
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(min, Math.min(max, parsed));
      const rounded = Math.round(clamped * 1000) / 1000;
      const normalized = rounded === 0 ? 0 : rounded;
      onChange(normalized);
      setDraft(formatTrimmedNumber(normalized));
    } else {
      setDraft(formatTrimmedNumber(safeValue));
    }
  };

  return (
    <div ref={wrapRef} className="relative inline-flex items-center">
      <div
        onMouseDown={(e) => {
          if (disabled) return;
          const target = e.target as HTMLElement;
          if (target.closest('button') || target === inputRef.current) return;
          e.preventDefault();
          inputRef.current?.focus();
        }}
        title={title || `${ariaLabel} (click to type or choose a preset)`}
        className={`flex items-center justify-between h-[22px] w-[82px] gap-1 px-1.5 rounded border border-slate-300 bg-white ${
          disabled
            ? 'opacity-60 cursor-not-allowed'
            : 'hover:bg-slate-50 focus-within:border-blue-500 focus-within:ring-1 focus-within:ring-blue-500/30 focus-within:bg-white cursor-text'
        }`}
      >
        <input
          ref={inputRef}
          type="text"
          inputMode="decimal"
          disabled={disabled}
          value={focused ? draft : `${formatTrimmedNumber(safeValue)}${unit}`}
          onFocus={(e) => {
            if (disabled) return;
            const inputEl = e.currentTarget;
            cancelBlurRef.current = false;
            setDraft(formatTrimmedNumber(safeValue));
            setFocused(true);
            window.requestAnimationFrame(() => {
              if (document.activeElement === inputEl) {
                inputEl.select();
              }
            });
          }}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            setFocused(false);
            if (cancelBlurRef.current) {
              cancelBlurRef.current = false;
              setDraft(formatTrimmedNumber(safeValue));
              return;
            }
            commit(draft);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              cancelBlurRef.current = false;
              commit(draft);
              setOpen(false);
              (e.currentTarget as HTMLInputElement).blur();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              cancelBlurRef.current = true;
              setDraft(formatTrimmedNumber(safeValue));
              setOpen(false);
              (e.currentTarget as HTMLInputElement).blur();
            }
          }}
          className="ribbon-seamless-input w-full min-w-0 bg-transparent border-0 outline-none p-0 m-0 text-right text-[11px] font-mono tabular-nums leading-none text-slate-800 disabled:cursor-not-allowed"
          aria-label={ariaLabel}
        />
        <button
          type="button"
          disabled={disabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (disabled) return;
            setOpen((v) => !v);
          }}
          className="p-0 bg-transparent border-0 text-slate-400 hover:text-slate-700 flex items-center shrink-0 disabled:cursor-not-allowed"
          title={`${ariaLabel} presets`}
          aria-label={`${ariaLabel} presets`}
        >
          <ChevronDown className="w-3 h-3" />
        </button>
      </div>
      <OverlayPortal id={dropdownPortalId} open={open && Boolean(menuPos) && !disabled}>
        {({ zIndex: dropdownZ }) =>
          menuPos ? (
            <div
              ref={dropdownRef}
              style={{
                left: menuPos.left,
                top: menuPos.top,
                minWidth: menuPos.minWidth,
                maxHeight: menuPos.maxHeight,
                zIndex: dropdownZ,
              }}
              className="fixed overflow-y-auto bg-white border border-slate-200 rounded-md shadow-lg py-0.5"
            >
              {presets.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    cancelBlurRef.current = true;
                    onChange(opt);
                    setDraft(formatTrimmedNumber(opt));
                    setOpen(false);
                    inputRef.current?.blur();
                  }}
                  className={`w-full px-2 py-1 text-left text-[11px] font-mono tabular-nums whitespace-nowrap hover:bg-blue-50 hover:text-blue-700 ${
                    Math.abs(safeValue - opt) < 0.0005
                      ? 'bg-blue-50 text-blue-700 font-semibold'
                      : 'text-slate-700'
                  }`}
                >
                  {opt === 0 && zeroLabel ? zeroLabel : `${opt}${unit}`}
                </button>
              ))}
            </div>
          ) : null
        }
      </OverlayPortal>
    </div>
  );
};

const SpacingNumberInput: React.FC<{
  value: number;
  min: number;
  max: number;
  step?: number;
  ariaLabel: string;
  disabled?: boolean;
  onChange: (nextVal: number) => void;
}> = ({ value, min, max, step = 0.5, ariaLabel, disabled = false, onChange }) => {
  const safeValue = Number.isFinite(value) ? clamp(value, min, max) : 0;
  const [draft, setDraft] = useState<string>(() => formatTrimmedNumber(safeValue));
  const [focused, setFocused] = useState(false);
  const cancelBlurRef = useRef(false);

  useEffect(() => {
    if (!focused) {
      setDraft(formatTrimmedNumber(safeValue));
    }
  }, [safeValue, focused]);

  const commit = (raw: string) => {
    if (disabled) return;
    const trimmed = raw.trim();
    const parsed = trimmed === '' || trimmed === '-' || trimmed === '.' || trimmed === '-.' ? NaN : Number(trimmed);
    if (Number.isFinite(parsed)) {
      const clamped = clamp(Math.round(parsed * 1000) / 1000, min, max);
      const normalized = Object.is(clamped, -0) ? 0 : clamped;
      onChange(normalized);
      setDraft(formatTrimmedNumber(normalized));
    } else {
      setDraft(formatTrimmedNumber(safeValue));
    }
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={ariaLabel}
      disabled={disabled}
      value={focused ? draft : formatTrimmedNumber(safeValue)}
      onFocus={(e) => {
        if (disabled) return;
        cancelBlurRef.current = false;
        setDraft(formatTrimmedNumber(safeValue));
        setFocused(true);
        const el = e.currentTarget;
        window.requestAnimationFrame(() => {
          if (document.activeElement === el) el.select();
        });
      }}
      onChange={(e) => {
        if (disabled) return;
        const raw = e.target.value;
        if (!/^-?\d*\.?\d*$/.test(raw.trim())) return;
        setDraft(raw);
        const trimmed = raw.trim();
        if (trimmed !== '' && trimmed !== '-' && trimmed !== '.' && trimmed !== '-.') {
          const parsed = Number(trimmed);
          if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
            onChange(Object.is(parsed, -0) ? 0 : parsed);
          }
        }
      }}
      onBlur={() => {
        setFocused(false);
        if (cancelBlurRef.current) {
          cancelBlurRef.current = false;
          setDraft(formatTrimmedNumber(safeValue));
          return;
        }
        commit(draft);
      }}
      onKeyDown={(e) => {
        if (disabled) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          cancelBlurRef.current = false;
          commit(draft);
          (e.currentTarget as HTMLInputElement).blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          cancelBlurRef.current = true;
          setDraft(formatTrimmedNumber(safeValue));
          (e.currentTarget as HTMLInputElement).blur();
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const delta = e.key === 'ArrowUp' ? step : -step;
          const next = clamp(Math.round((safeValue + delta) * 1000) / 1000, min, max);
          const normalized = Object.is(next, -0) ? 0 : next;
          onChange(normalized);
          setDraft(formatTrimmedNumber(normalized));
        }
      }}
      className="w-16 px-1.5 py-0.5 text-[11px] font-mono tabular-nums bg-white border border-slate-300 rounded disabled:opacity-60 disabled:cursor-not-allowed"
    />
  );
};

export const FormatPresetModal: React.FC<FormatPresetModalProps> = ({
  presets,
  activePresetId,
  initialPresetRequest,
  hasSelection = false,
  activeTool,
  initialSection,
  allowBorder = true,
  allowFill = true,
  allowTextColor,
  currentStyle,
  onSelectPreset,
  onUpdatePreset,
  onAddPreset,
  onDeletePreset,
  onApplyColorsToCurrent,
  onClose,
}) => {
  const isFormTool = Boolean(activeTool && isFormFieldType(activeTool));
  const isFormCheckOrRadioTool =
    activeTool === 'form-checkbox' || activeTool === 'form-radio';
  const showTextColor =
    allowTextColor ?? Boolean(activeTool && isTextOrMarkColorCapable(activeTool));
  const isHighlightTool = activeTool === 'highlight' || activeTool === 'area-highlight';

  const [editingPresetId, setEditingPresetId] = useState<string>(() => {
    if (initialPresetRequest?.id && presets.some((p) => p.id === initialPresetRequest.id)) {
      return initialPresetRequest.id;
    }
    if (activePresetId && presets.some((p) => p.id === activePresetId)) {
      return activePresetId;
    }
    return presets[0]?.id || '';
  });
  const [colorTab, setColorTab] = useState<'border' | 'fill' | 'text'>(() => {
    if (initialSection === 'border' && allowBorder) return 'border';
    if (initialSection === 'fill' && allowFill) return 'fill';
    if (initialSection === 'text' && showTextColor) return 'text';
    return !allowBorder && allowFill ? 'fill' : 'border';
  });
  const [expandedOverrides, setExpandedOverrides] = useState<boolean>(false);
  const [advancedBlendingOpen, setAdvancedBlendingOpen] = useState<boolean>(false);
  const isTopmostRef = useRef<boolean>(true);

  const {
    panelRef: modalPanelRef,
    touchingEdges: modalTouchingEdges,
    handleHeaderPointerDown,
    handleResizePointerDown,
    resetSize,
    panelPositionStyle,
  } = useDraggableModalWindow({
    id: 'format-preset-modal',
    open: true,
    defaultSize: { width: expandedOverrides && !isHighlightTool ? 896 : 448, height: 540 },
    minWidth: expandedOverrides && !isHighlightTool ? 640 : 340,
    minHeight: 320,
    persistAnchor: false,
  });

  useEffect(() => {
    if (initialPresetRequest?.id && presets.some((p) => p.id === initialPresetRequest.id)) {
      setEditingPresetId(initialPresetRequest.id);
    }
  }, [initialPresetRequest, presets]);

  const prevActiveToolRef = useRef<ToolId | null>(activeTool);
  const prevActivePresetIdRef = useRef<string | null>(activePresetId);
  useEffect(() => {
    const toolChanged = prevActiveToolRef.current !== activeTool;
    const activePresetChanged = prevActivePresetIdRef.current !== activePresetId;
    prevActiveToolRef.current = activeTool;
    prevActivePresetIdRef.current = activePresetId;

    if (toolChanged) {
      const nextId =
        activePresetId && presets.some((p) => p.id === activePresetId)
          ? activePresetId
          : presets[0]?.id || '';
      setEditingPresetId(nextId);
      return;
    }
    if (activePresetChanged && activePresetId && presets.some((p) => p.id === activePresetId)) {
      setEditingPresetId(activePresetId);
      return;
    }
    if (!presets.some((p) => p.id === editingPresetId)) {
      const fallback =
        activePresetId && presets.some((p) => p.id === activePresetId)
          ? activePresetId
          : presets[0]?.id || '';
      if (fallback) setEditingPresetId(fallback);
    }
  }, [activeTool, activePresetId, presets, editingPresetId]);

  useEffect(() => {
    if (initialSection === 'border' && allowBorder) {
      setColorTab('border');
    } else if (initialSection === 'fill' && allowFill) {
      setColorTab('fill');
    } else if (initialSection === 'text' && showTextColor) {
      setColorTab('text');
    }
  }, [initialSection, allowBorder, allowFill, showTextColor]);

  useEffect(() => {
    if (colorTab === 'border' && !allowBorder) {
      setColorTab(allowFill ? 'fill' : showTextColor ? 'text' : 'border');
    } else if (colorTab === 'fill' && !allowFill) {
      setColorTab(allowBorder ? 'border' : showTextColor ? 'text' : 'fill');
    } else if (colorTab === 'text' && !showTextColor) {
      setColorTab(allowBorder ? 'border' : 'fill');
    }
  }, [allowBorder, allowFill, showTextColor, colorTab]);

  const selectedPreset = presets.find((p) => p.id === editingPresetId) || presets[0];
  const isLockedPreset = Boolean(selectedPreset?.isLocked);

  useEffect(() => {
    if ((isLockedPreset || isHighlightTool) && expandedOverrides) {
      setExpandedOverrides(false);
    }
  }, [isLockedPreset, isHighlightTool, expandedOverrides]);

  const selectedPresetTextColor =
    selectedPreset?.textColor ||
    selectedPreset?.overrideValues?.textColor ||
    currentStyle.textColor ||
    '#0F172A';
  const selectedPresetTextOpacity =
    selectedPreset?.textOpacity ??
    selectedPreset?.overrideValues?.textOpacity ??
    currentStyle.textOpacity ??
    1;
  const selectedPresetFillOpacity =
    selectedPreset?.fillOpacity ?? currentStyle.fillOpacity ?? 1;
  const selectedPresetHighlightTextOpacity =
    selectedPreset?.highlightTextOpacity ??
    selectedPreset?.overrideValues?.highlightTextOpacity ??
    currentStyle.highlightTextOpacity ??
    0;
  const previewHighlightColor =
    selectedPreset?.fillColor && selectedPreset.fillColor !== 'transparent'
      ? selectedPreset.fillColor
      : currentStyle.fillColor && currentStyle.fillColor !== 'transparent'
      ? currentStyle.fillColor
      : '#FFF300';

  const activeColorValue =
    colorTab === 'border'
      ? selectedPreset?.borderColor || currentStyle.strokeColor || '#DC2626'
      : colorTab === 'fill'
      ? selectedPreset?.fillColor || currentStyle.fillColor || 'transparent'
      : selectedPresetTextColor;

  const isTransparent = activeColorValue === 'transparent';
  const effectiveHex = isTransparent ? '#FFFFFF' : activeColorValue.toUpperCase();
  const [hsl, setHsl] = useState<{ h: number; s: number; l: number }>(() => hexToHsl(effectiveHex));
  const [hexDraft, setHexDraft] = useState<string>(effectiveHex);
  const [rgbDraft, setRgbDraft] = useState<{ r: string; g: string; b: string }>(() => {
    const t = hexToRgbTuple(effectiveHex);
    return { r: String(t.r), g: String(t.g), b: String(t.b) };
  });

  const matrixRef = useRef<HTMLDivElement | null>(null);
  const lumRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const val =
      colorTab === 'border'
        ? selectedPreset?.borderColor || currentStyle.strokeColor
        : colorTab === 'fill'
        ? selectedPreset?.fillColor || currentStyle.fillColor
        : selectedPreset?.textColor ||
          selectedPreset?.overrideValues?.textColor ||
          currentStyle.textColor ||
          '#0F172A';
    if (val && val !== 'transparent') {
      const upper = val.toUpperCase();
      setHsl(hexToHsl(upper));
      setHexDraft(upper);
      const t = hexToRgbTuple(upper);
      setRgbDraft({ r: String(t.r), g: String(t.g), b: String(t.b) });
    }
  }, [
    editingPresetId,
    colorTab,
    selectedPreset?.borderColor,
    selectedPreset?.fillColor,
    selectedPreset?.textColor,
    selectedPreset?.overrideValues?.textColor,
    currentStyle.strokeColor,
    currentStyle.fillColor,
    currentStyle.textColor,
  ]);

  const cleanupEmptyOverridesIfNeeded = useCallback(() => {
    if (!selectedPreset || selectedPreset.isLocked || !selectedPreset.saveMoreOptions) return;
    const validNonColorKeys = selectedPreset.overrideKeys.filter(
      (k) => !PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS.has(k)
    );
    if (validNonColorKeys.length === 0) {
      onUpdatePreset(selectedPreset.id, {
        saveMoreOptions: false,
        overrideKeys: [],
      });
    }
  }, [selectedPreset, onUpdatePreset]);

  const handleCloseModal = useCallback(() => {
    cleanupEmptyOverridesIfNeeded();
    onClose();
  }, [cleanupEmptyOverridesIfNeeded, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.defaultPrevented) return;
      if (!isTopmostRef.current) return;
      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl) {
        const tag = activeEl.tagName;
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
          activeEl.blur();
          return;
        }
      }
      handleCloseModal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleCloseModal]);

  if (!selectedPreset) return null;

  const commitColor = (nextColor: string) => {
    if (isLockedPreset) return;
    const normalized = nextColor === 'transparent' ? 'transparent' : nextColor.toUpperCase();
    if (colorTab === 'border') {
      if (!allowBorder) return;
      const nextBorderOp =
        normalized === 'transparent'
          ? 0
          : (selectedPreset.borderOpacity ?? currentStyle.borderOpacity ?? 0) <= 0
          ? 1
          : selectedPreset.borderOpacity ?? currentStyle.borderOpacity ?? 1;
      const presetPatch: Partial<FormatPreset> = {
        borderColor: normalized,
        borderOpacity: nextBorderOp,
      };
      const applyPatch: Partial<AnnotationStyle> = {
        strokeColor: normalized,
        borderOpacity: nextBorderOp,
      };
      if (!selectedPreset.isCustomName) {
        presetPatch.name = generatePresetAutoName(
          normalized,
          selectedPreset.fillColor,
          selectedPreset.fillOpacity,
          showTextColor ? selectedPresetTextColor : undefined
        );
      }
      onUpdatePreset(selectedPreset.id, presetPatch);
      if (selectedPreset.id === activePresetId) {
        onApplyColorsToCurrent(applyPatch);
      }
    } else if (colorTab === 'fill') {
      if (!allowFill) return;
      const nextFillOp =
        normalized === 'transparent'
          ? 0
          : (selectedPreset.fillOpacity ?? currentStyle.fillOpacity ?? 0) <= 0
          ? 1
          : selectedPreset.fillOpacity ?? currentStyle.fillOpacity ?? 1;
      const presetPatch: Partial<FormatPreset> = { fillColor: normalized, fillOpacity: nextFillOp };
      if (!selectedPreset.isCustomName) {
        presetPatch.name = generatePresetAutoName(
          selectedPreset.borderColor,
          normalized,
          nextFillOp,
          showTextColor ? selectedPresetTextColor : undefined
        );
      }
      onUpdatePreset(selectedPreset.id, presetPatch);
      if (selectedPreset.id === activePresetId) {
        onApplyColorsToCurrent({ fillColor: normalized, fillOpacity: nextFillOp });
      }
    } else {
      if (!showTextColor || normalized === 'transparent') return;
      const nextTextOp =
        selectedPresetTextOpacity <= 0 ? 1 : selectedPresetTextOpacity;
      const presetPatch: Partial<FormatPreset> = {
        textColor: normalized,
        textOpacity: nextTextOp,
      };
      if (!selectedPreset.isCustomName) {
        presetPatch.name = generatePresetAutoName(
          selectedPreset.borderColor,
          selectedPreset.fillColor,
          selectedPreset.fillOpacity,
          normalized
        );
      }
      onUpdatePreset(selectedPreset.id, presetPatch);
      if (selectedPreset.id === activePresetId) {
        onApplyColorsToCurrent({ textColor: normalized, textOpacity: nextTextOp });
      }
    }
    if (normalized !== 'transparent') {
      setHexDraft(normalized);
      const t = hexToRgbTuple(normalized);
      setRgbDraft({ r: String(t.r), g: String(t.g), b: String(t.b) });
    }
  };

  const commitHsl = (nextHsl: { h: number; s: number; l: number }) => {
    if (isLockedPreset) return;
    setHsl(nextHsl);
    const hex = hslToHex(nextHsl.h, nextHsl.s, nextHsl.l);
    commitColor(hex);
  };

  const handleMatrixPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isLockedPreset) return;
    const el = matrixRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const nx = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    const ny = clamp((e.clientY - rect.top) / rect.height, 0, 1);
    const nextH = Math.round(nx * 359);
    const nextS = Math.round((1 - ny) * 100);
    const nextL = hsl.l <= 2 || hsl.l >= 98 ? 50 : hsl.l;
    commitHsl({ h: nextH, s: nextS, l: nextL });
  };

  const handleLumPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isLockedPreset) return;
    const el = lumRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ny = clamp((e.clientY - rect.top) / rect.height, 0, 1);
    const nextL = Math.round((1 - ny) * 100);
    commitHsl({ ...hsl, l: nextL });
  };

  const handleAddNewPreset = () => {
    const newId = `preset-custom-${Date.now()}`;
    const basePreset = isLockedPreset
      ? presets.find((p) => !p.isLocked) || {
          borderColor: '#DC2626',
          fillColor: '#FFFFFF',
          borderOpacity: 1,
          fillOpacity: 1,
          textColor: '#0F172A',
          textOpacity: 1,
        }
      : selectedPreset;
    const nextBorder = allowBorder ? basePreset.borderColor : 'transparent';
    const nextFill = allowFill ? basePreset.fillColor : 'transparent';
    const nextBorderOp = allowBorder ? basePreset.borderOpacity ?? (nextBorder === 'transparent' ? 0 : 1) : 0;
    const nextFillOp = allowFill ? basePreset.fillOpacity ?? (nextFill === 'transparent' ? 0 : 1) : 0;
    const nextTextColor = showTextColor
      ? basePreset.textColor ||
        ('overrideValues' in basePreset ? basePreset.overrideValues?.textColor : undefined) ||
        currentStyle.textColor ||
        '#0F172A'
      : undefined;
    const nextTextOp = showTextColor
      ? basePreset.textOpacity ??
        ('overrideValues' in basePreset ? basePreset.overrideValues?.textOpacity : undefined) ??
        currentStyle.textOpacity ??
        1
      : undefined;
    const nextHighlightTextOp = isHighlightTool
      ? ('highlightTextOpacity' in basePreset ? basePreset.highlightTextOpacity : undefined) ??
        ('overrideValues' in basePreset
          ? basePreset.overrideValues?.highlightTextOpacity
          : undefined) ??
        currentStyle.highlightTextOpacity ??
        0
      : undefined;
    const newPreset: FormatPreset = {
      id: newId,
      name: generatePresetAutoName(nextBorder, nextFill, nextFillOp, nextTextColor),
      isCustomName: false,
      borderColor: nextBorder,
      fillColor: nextFill,
      borderOpacity: nextBorderOp,
      fillOpacity: nextFillOp,
      ...(isHighlightTool ? { highlightTextOpacity: nextHighlightTextOp } : {}),
      ...(showTextColor ? { textColor: nextTextColor, textOpacity: nextTextOp } : {}),
      isDefault: false,
      saveMoreOptions: false,
      allowMainTabSync: false,
      overrideKeys: [],
      overrideValues: {},
    };
    onAddPreset(newPreset);
    setEditingPresetId(newId);
  };

  const toolDescriptors = getAvailableStyleDescriptorsForTool(activeTool).filter(
    (d) => !PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS.has(d.key)
  );
  const visibleDescriptorKeySet = new Set<StyleOverrideKey>(toolDescriptors.map((d) => d.key));
  const checkedVisibleOverrideKeys = selectedPreset.overrideKeys.filter(
    (k) => !PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS.has(k) && visibleDescriptorKeySet.has(k)
  );
  const allVisibleOverridesChecked =
    toolDescriptors.length > 0 && checkedVisibleOverrideKeys.length === toolDescriptors.length;

  const getCurrentOverrideFallback = (key: StyleOverrideKey) =>
    (key === 'autoShrink'
      ? currentStyle.autoShrink ?? true
      : currentStyle[key] ?? DEFAULT_STYLE[key]) as AnnotationStyle[typeof key];

  const toggleOverrideKey = (key: StyleOverrideKey) => {
    if (isLockedPreset) return;
    if (PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS.has(key)) return;
    const cleanExistingKeys = selectedPreset.overrideKeys.filter(
      (k) => !PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS.has(k)
    );
    const exists = cleanExistingKeys.includes(key);
    const nextKeys = exists
      ? cleanExistingKeys.filter((k) => k !== key)
      : [...cleanExistingKeys, key];
    const nextValues = { ...selectedPreset.overrideValues };
    if (!exists && nextValues[key] === undefined) {
      (nextValues as Record<string, unknown>)[key] = getCurrentOverrideFallback(key);
    }
    if (exists && nextKeys.length === 0) {
      onUpdatePreset(selectedPreset.id, {
        saveMoreOptions: false,
        overrideKeys: [],
        overrideValues: nextValues,
      });
      setExpandedOverrides(false);
      return;
    }
    onUpdatePreset(selectedPreset.id, {
      overrideKeys: nextKeys,
      overrideValues: nextValues,
    });
    if (!exists && selectedPreset.id === activePresetId && selectedPreset.saveMoreOptions && nextValues[key] !== undefined) {
      onApplyColorsToCurrent({ [key]: nextValues[key] });
    }
  };

  const setOverrideValue = <K extends StyleOverrideKey>(key: K, val: AnnotationStyle[K]) => {
    if (isLockedPreset) return;
    if (PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS.has(key)) return;
    const cleanExistingKeys = selectedPreset.overrideKeys.filter(
      (k) => !PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS.has(k)
    );
    const nextKeys = cleanExistingKeys.includes(key)
      ? cleanExistingKeys
      : [...cleanExistingKeys, key];
    onUpdatePreset(selectedPreset.id, {
      overrideKeys: nextKeys,
      overrideValues: {
        ...selectedPreset.overrideValues,
        [key]: val,
      },
    });
    if (selectedPreset.id === activePresetId && selectedPreset.saveMoreOptions) {
      onApplyColorsToCurrent({ [key]: val });
    }
  };

  const renderOverrideControl = (key: StyleOverrideKey) => {
    const val = selectedPreset.overrideValues[key] ?? currentStyle[key] ?? DEFAULT_STYLE[key];
    switch (key) {
      case 'textHighlightColor': {
        const strVal = String(val || 'transparent');
        return (
          <div className="flex items-center gap-1.5">
            <input
              type="color"
              disabled={isLockedPreset}
              value={strVal === 'transparent' ? '#FFFFFF' : strVal}
              onChange={(e) => setOverrideValue('textHighlightColor', e.target.value.toUpperCase())}
              className="w-6 h-6 rounded border border-slate-300 cursor-pointer p-0 bg-white disabled:opacity-60 disabled:cursor-not-allowed"
            />
            <button
              type="button"
              disabled={isLockedPreset}
              onClick={() => setOverrideValue('textHighlightColor', 'transparent')}
              className={`px-1.5 py-0.5 text-[10px] rounded border disabled:opacity-60 disabled:cursor-not-allowed ${
                strVal === 'transparent'
                  ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold'
                  : 'bg-white border-slate-300 text-slate-600'
              }`}
            >
              None
            </button>
          </div>
        );
      }
      case 'opacity': {
        return (
          <div className="flex items-center gap-1.5">
            <input
              type="range"
              disabled={isLockedPreset}
              min={0}
              max={1}
              step={0.05}
              value={Number(val ?? 1)}
              onChange={(e) => setOverrideValue('opacity', Number(e.target.value))}
              className="w-20 accent-blue-600"
            />
            <InlineEditableNumber
              value={Math.round(Number(val ?? 1) * 100)}
              min={0}
              max={100}
              decimals={0}
              suffix="%"
              disabled={isLockedPreset}
              ariaLabel="Opacity (%)"
              onChange={(pct) => setOverrideValue('opacity', Math.round(pct) / 100)}
              className="text-[11px] font-mono tabular-nums w-9 text-right"
            />
          </div>
        );
      }
      case 'strokeWidth': {
        const currentSw = Number.isFinite(Number(val)) ? Number(val) : isFormTool ? 1 : 2;
        return (
          <NumericPresetOverrideInput
            value={currentSw}
            min={isFormTool ? 0 : 0.1}
            max={72}
            unit="pt"
            presets={isFormTool ? [0, ...LINE_THICKNESS_OPTIONS] : LINE_THICKNESS_OPTIONS}
            zeroLabel={isFormTool ? '0pt (None)' : undefined}
            ariaLabel="Line Thickness (pt)"
            disabled={isLockedPreset}
            onChange={(nextVal) => setOverrideValue('strokeWidth', nextVal)}
          />
        );
      }
      case 'lineStyle':
        return (
          <select
            disabled={isLockedPreset}
            value={(val as LineStyle) || 'solid'}
            onChange={(e) => setOverrideValue('lineStyle', e.target.value as LineStyle)}
            className="px-1.5 py-0.5 text-[11px] bg-white border border-slate-300 rounded disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {LINE_STYLE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        );
      case 'paddingPt': {
        const currentPad = Number.isFinite(Number(val)) ? Number(val) : 2;
        return (
          <NumericPresetOverrideInput
            value={currentPad}
            min={-12}
            max={72}
            unit="pt"
            presets={PADDING_PT_PRESET_OPTIONS}
            ariaLabel="Box Padding (pt)"
            disabled={isLockedPreset}
            onChange={(nextVal) => setOverrideValue('paddingPt', nextVal)}
          />
        );
      }
      case 'formBorderStyle':
        return (
          <select
            disabled={isLockedPreset}
            value={(val as FormBorderStyle) || 'solid'}
            onChange={(e) => setOverrideValue('formBorderStyle', e.target.value as FormBorderStyle)}
            className="px-1.5 py-0.5 text-[11px] bg-white border border-slate-300 rounded disabled:opacity-60 disabled:cursor-not-allowed"
          >
            <option value="solid">Solid</option>
            <option value="dashed">Dashed</option>
            <option value="beveled">Beveled</option>
            <option value="inset">Inset</option>
            {activeTool !== 'form-radio' && <option value="underline">Underline</option>}
          </select>
        );
      case 'lineStartCap':
      case 'lineEndCap':
        return (
          <select
            disabled={isLockedPreset}
            value={(val as LineCapStyle) || 'none'}
            onChange={(e) => setOverrideValue(key, e.target.value as LineCapStyle)}
            className="px-1.5 py-0.5 text-[11px] bg-white border border-slate-300 rounded disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {LINE_CAP_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        );
      case 'lineStartCapAlign':
      case 'lineEndCapAlign':
        return (
          <select
            disabled={isLockedPreset}
            value={(val as LineCapAlign) || 'center'}
            onChange={(e) => setOverrideValue(key, e.target.value as LineCapAlign)}
            className="px-1.5 py-0.5 text-[11px] bg-white border border-slate-300 rounded disabled:opacity-60 disabled:cursor-not-allowed"
          >
            <option value="center">Center</option>
            <option value="edge">Right Edge</option>
          </select>
        );
      case 'fontFamily': {
        const rawFam = String(val || '');
        const resolvedFam = isFormTool
          ? normalizeToStandardPdfFontFamily(rawFam)
          : resolveAnnotationCssFontFamily(rawFam);
        const hasCustomOption =
          !isFormTool &&
          Boolean(rawFam.trim()) &&
          !isStandardPdfFontFamily(rawFam);
        return (
          <select
            disabled={isLockedPreset}
            value={resolvedFam}
            onChange={(e) => setOverrideValue('fontFamily', e.target.value)}
            className="px-1.5 py-0.5 text-[11px] bg-white border border-slate-300 rounded max-w-[130px] disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {hasCustomOption && (
              <option value={resolvedFam}>{formatFontFamilyDisplayLabel(resolvedFam)}</option>
            )}
            {FONT_FAMILY_OPTIONS.map((f) => (
              <option key={f.label} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        );
      }
      case 'fontSize': {
        const currentFs = Number.isFinite(Number(val)) && Number(val) > 0 ? Number(val) : 12;
        return (
          <NumericPresetOverrideInput
            value={currentFs}
            min={4}
            max={200}
            unit="pt"
            presets={FONT_SIZE_OPTIONS}
            ariaLabel="Font Size (pt)"
            disabled={isLockedPreset}
            onChange={(nextVal) => setOverrideValue('fontSize', nextVal)}
          />
        );
      }
      case 'fontWeight':
        return (
          <button
            type="button"
            disabled={isLockedPreset}
            onClick={() => setOverrideValue('fontWeight', val === 'bold' ? 'normal' : 'bold')}
            className={`px-2 py-0.5 text-[11px] rounded border font-bold disabled:opacity-60 disabled:cursor-not-allowed ${
              val === 'bold'
                ? 'bg-blue-50 border-blue-500 text-blue-700'
                : 'bg-white border-slate-300 text-slate-600'
            }`}
          >
            Bold
          </button>
        );
      case 'fontStyle':
        return (
          <button
            type="button"
            disabled={isLockedPreset}
            onClick={() => setOverrideValue('fontStyle', val === 'italic' ? 'normal' : 'italic')}
            className={`px-2 py-0.5 text-[11px] rounded border italic disabled:opacity-60 disabled:cursor-not-allowed ${
              val === 'italic'
                ? 'bg-blue-50 border-blue-500 text-blue-700'
                : 'bg-white border-slate-300 text-slate-600'
            }`}
          >
            Italic
          </button>
        );
      case 'underline':
      case 'strikethrough':
        return (
          <button
            type="button"
            disabled={isLockedPreset}
            onClick={() => setOverrideValue(key, !val)}
            className={`px-2 py-0.5 text-[11px] rounded border disabled:opacity-60 disabled:cursor-not-allowed ${
              val
                ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold'
                : 'bg-white border-slate-300 text-slate-600'
            }`}
          >
            {val ? 'On' : 'Off'}
          </button>
        );
      case 'textScript':
        return (
          <select
            disabled={isLockedPreset}
            value={(val as TextScriptMode) || 'normal'}
            onChange={(e) => setOverrideValue('textScript', e.target.value as TextScriptMode)}
            className="px-1.5 py-0.5 text-[11px] bg-white border border-slate-300 rounded disabled:opacity-60 disabled:cursor-not-allowed"
          >
            <option value="normal">Normal</option>
            <option value="superscript">Superscript</option>
            <option value="subscript">Subscript</option>
          </select>
        );
      case 'charScaleX':
        return (
          <input
            type="number"
            disabled={isLockedPreset}
            min={50}
            max={200}
            step={5}
            value={Number(val ?? 100)}
            onChange={(e) => setOverrideValue('charScaleX', clamp(Number(e.target.value) || 100, 50, 200))}
            className="w-16 px-1.5 py-0.5 text-[11px] font-mono bg-white border border-slate-300 rounded disabled:opacity-60 disabled:cursor-not-allowed"
          />
        );
      case 'letterSpacing':
      case 'wordSpacing':
      case 'spaceBefore':
      case 'spaceAfter':
        return (
          <SpacingNumberInput
            value={Number(val ?? 0)}
            min={-2}
            max={36}
            step={0.5}
            ariaLabel={key}
            disabled={isLockedPreset}
            onChange={(nextVal) => setOverrideValue(key, nextVal)}
          />
        );
      case 'textAlign':
        return (
          <select
            disabled={isLockedPreset}
            value={(val as TextAlignment) || 'left'}
            onChange={(e) => setOverrideValue('textAlign', e.target.value as TextAlignment)}
            className="px-1.5 py-0.5 text-[11px] bg-white border border-slate-300 rounded disabled:opacity-60 disabled:cursor-not-allowed"
          >
            <option value="left">Left</option>
            <option value="center">Center</option>
            <option value="right">Right</option>
            <option value="justify">Justify</option>
          </select>
        );
      case 'verticalAlign':
        return (
          <select
            disabled={isLockedPreset}
            value={(val as TextVerticalAlign) || 'top'}
            onChange={(e) => setOverrideValue('verticalAlign', e.target.value as TextVerticalAlign)}
            className="px-1.5 py-0.5 text-[11px] bg-white border border-slate-300 rounded disabled:opacity-60 disabled:cursor-not-allowed"
          >
            <option value="top">Top</option>
            <option value="middle">Center</option>
            <option value="bottom">Bottom</option>
          </select>
        );
      case 'listType':
        return (
          <select
            disabled={isLockedPreset}
            value={(val as TextListType) || 'none'}
            onChange={(e) => setOverrideValue('listType', e.target.value as TextListType)}
            className="px-1.5 py-0.5 text-[11px] bg-white border border-slate-300 rounded disabled:opacity-60 disabled:cursor-not-allowed"
          >
            <option value="none">None</option>
            <option value="bullet">Bulleted</option>
            <option value="number">Numbered</option>
          </select>
        );
      case 'lineHeight': {
        const currentLh = Number.isFinite(Number(val)) && Number(val) >= 1 ? Number(val) : 1;
        return (
          <NumericPresetOverrideInput
            value={currentLh}
            min={1}
            max={5}
            unit="x"
            presets={LINE_HEIGHT_PRESET_OPTIONS}
            ariaLabel="Line Spacing"
            disabled={isLockedPreset}
            onChange={(nextVal) => setOverrideValue('lineHeight', nextVal)}
          />
        );
      }
      case 'textIndentLevel':
        return (
          <input
            type="number"
            disabled={isLockedPreset}
            min={0}
            max={6}
            step={1}
            value={Number(val ?? 0)}
            onChange={(e) => setOverrideValue('textIndentLevel', clamp(Number(e.target.value) || 0, 0, 6))}
            className="w-14 px-1.5 py-0.5 text-[11px] font-mono bg-white border border-slate-300 rounded disabled:opacity-60 disabled:cursor-not-allowed"
          />
        );
      case 'autoShrink': {
        const isOn = val !== false;
        return (
          <button
            type="button"
            disabled={isLockedPreset}
            onClick={() => setOverrideValue('autoShrink', !isOn)}
            className={`px-2 py-0.5 text-[11px] rounded border disabled:opacity-60 disabled:cursor-not-allowed ${
              isOn
                ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold'
                : 'bg-white border-slate-300 text-slate-600'
            }`}
          >
            {isOn ? 'On' : 'Off'}
          </button>
        );
      }
      case 'autoGrowRight':
      case 'autoGrowDown':
        return (
          <button
            type="button"
            disabled={isLockedPreset}
            onClick={() => setOverrideValue(key, !val)}
            className={`px-2 py-0.5 text-[11px] rounded border disabled:opacity-60 disabled:cursor-not-allowed ${
              val
                ? 'bg-blue-50 border-blue-500 text-blue-700 font-semibold'
                : 'bg-white border-slate-300 text-slate-600'
            }`}
          >
            {val ? 'On' : 'Off'}
          </button>
        );
      default:
        return null;
    }
  };

  const pureSatColor = `hsl(${hsl.h}, ${hsl.s}%, 50%)`;
  const showOverridesDrawer = expandedOverrides && !isHighlightTool && !isLockedPreset;

  return (
    <OverlayPortal id="format-preset-modal">
      {({ zIndex, bringToFront, isTopmost }) => {
        isTopmostRef.current = isTopmost;
        return (
        <div
          ref={modalPanelRef}
          role="dialog"
          aria-modal="false"
          aria-label="Format Presets"
          data-overlay-floating="true"
          onPointerDownCapture={bringToFront}
          style={{ ...panelPositionStyle, zIndex }}
          className="fixed pointer-events-auto bg-white rounded-lg border border-slate-200/90 shadow-2xl ring-1 ring-slate-900/15 overflow-hidden flex"
        >
        {/* Left / Primary Color & Presets Panel */}
        <div
          className={`flex flex-col min-h-0 ${
            showOverridesDrawer ? 'w-[420px] max-w-[52%] border-r border-slate-200 shrink-0' : 'w-full flex-1'
          }`}
        >
          <div
            onPointerDown={handleHeaderPointerDown}
            className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50 cursor-grab active:cursor-grabbing select-none"
          >
            <div className="flex items-center gap-2">
              <Palette className="w-4 h-4 text-blue-600" />
              <h3 className="text-sm font-semibold text-slate-900">
                {showTextColor ? 'Border, Fill & Text Color Studio' : 'Border, Fill & Preset Studio'}
              </h3>
            </div>
            {!showOverridesDrawer && (
              <button
                type="button"
                aria-label="Close"
                onClick={handleCloseModal}
                className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-200/70"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="flex-1 min-h-0 p-4 space-y-3.5 overflow-y-auto">
            {/* Presets Strip inside Modal */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-700">
                  Style Presets ({presets.length})
                </span>
                <button
                  type="button"
                  onClick={handleAddNewPreset}
                  className="flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded transition-colors"
                >
                  <Plus className="w-3 h-3" />
                  <span>Add Preset</span>
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {presets.map((p) => {
                  const isEditing = p.id === selectedPreset.id;
                  const hasExtraOverrides =
                    !p.isLocked &&
                    p.saveMoreOptions &&
                    p.overrideKeys.some((k) => !PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS.has(k));
                  return (
                    <div key={p.id} className="relative group">
                      <button
                        type="button"
                        onClick={() => {
                          if (p.id !== selectedPreset.id) {
                            cleanupEmptyOverridesIfNeeded();
                          }
                          setEditingPresetId(p.id);
                          onSelectPreset(p.id);
                        }}
                        data-pdf-paper="true"
                        title={p.isLocked ? `${p.name} (Locked Default)` : p.name}
                        className={`pdf-preset-checkerboard relative w-9 h-8 p-0 rounded border flex items-center justify-center transition-all ${
                          isEditing
                            ? 'ring-2 ring-blue-600 ring-offset-1 border-blue-500'
                            : 'border-slate-300 hover:border-slate-400'
                        }`}
                      >
                        <PresetShapePreview preset={p} tool={activeTool} />
                        {p.isLocked ? (
                          <span
                            title="Locked default preset"
                            className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-slate-700 text-white flex items-center justify-center shadow-xs"
                          >
                            <Lock className="w-2 h-2" />
                          </span>
                        ) : (
                          hasExtraOverrides && (
                            <span
                              title="Has saved tool options"
                              className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-blue-600 text-white flex items-center justify-center shadow-xs"
                            >
                              <SlidersHorizontal className="w-2 h-2" />
                            </span>
                          )
                        )}
                      </button>
                      {!p.isDefault && !p.isLocked && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeletePreset(p.id);
                            if (editingPresetId === p.id && presets[0]) {
                              setEditingPresetId(presets[0].id);
                            }
                          }}
                          title="Delete custom preset"
                          className="hidden group-hover:flex absolute -bottom-1 -right-1 w-3.5 h-3.5 rounded-full bg-red-600 text-white items-center justify-center shadow"
                        >
                          <Trash2 className="w-2 h-2" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="flex items-center gap-1.5 pt-0.5">
                <span className="text-[10px] text-slate-500 shrink-0">Preset Name:</span>
                <input
                  type="text"
                  disabled={isLockedPreset}
                  value={selectedPreset.name}
                  onChange={(e) =>
                    onUpdatePreset(selectedPreset.id, {
                      name: e.target.value,
                      isCustomName: true,
                    })
                  }
                  className="flex-1 min-w-0 px-2 py-0.5 text-xs bg-slate-50 border border-slate-300 rounded text-slate-900 focus:outline-none focus:border-blue-500 disabled:opacity-60 disabled:cursor-not-allowed"
                />
                {!isLockedPreset &&
                  (() => {
                    const autoName = generatePresetAutoName(
                      selectedPreset.borderColor,
                      selectedPreset.fillColor,
                      selectedPreset.fillOpacity,
                      showTextColor ? selectedPresetTextColor : undefined
                    );
                    if (!selectedPreset.isCustomName && selectedPreset.name === autoName) {
                      return null;
                    }
                    return (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdatePreset(selectedPreset.id, {
                            name: autoName,
                            isCustomName: false,
                          })
                        }
                        title={`Reset name to "${autoName}"`}
                        className="flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded shrink-0 transition-colors"
                      >
                        <RotateCcw className="w-2.5 h-2.5" />
                        <span>Reset</span>
                      </button>
                    );
                  })()}
              </div>
            </div>

            {isLockedPreset && (
              <div className="px-2.5 py-2 rounded border border-amber-200 bg-amber-50 text-[11px] text-amber-900 flex items-start gap-2">
                <Lock className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
                <span>
                  {activeTool === 'form-button'
                    ? 'Preset 1 is permanently locked to the default Pushbutton style (slate border, light gray fill, dark text). Select Presets 2+ or add a preset to customize independent Pushbutton styles.'
                    : activeTool && isFormFieldType(activeTool)
                    ? `Preset 1 is permanently locked to the borderless default ${formatToolOrTypeLabel(
                        activeTool
                      )} style (transparent fill, dark text/mark, no border). Select Presets 2+ or add a preset to customize independent ${formatToolOrTypeLabel(
                        activeTool
                      )} styles.`
                    : 'Preset 1 is permanently locked to the borderless default typewriter style (transparent fill, black text, no border). Select Presets 2+ or add a preset to customize independent Typewriter styles.'}
                </span>
              </div>
            )}

            {/* Border Color / Fill Color / Text Color Tabs */}
            {(allowBorder || allowFill || showTextColor) && (
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
                {allowBorder && (
                  <button
                    type="button"
                    onClick={() => setColorTab('border')}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 text-xs font-semibold rounded transition-colors ${
                      colorTab === 'border'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <span
                      className="w-3 h-3 rounded-[2px] border border-slate-400 shrink-0"
                      style={{
                        backgroundColor:
                          selectedPreset.borderColor === 'transparent'
                            ? '#FFFFFF'
                            : selectedPreset.borderColor,
                        backgroundImage:
                          selectedPreset.borderColor === 'transparent'
                            ? 'linear-gradient(135deg, transparent 44%, #dc2626 45%, #dc2626 55%, transparent 56%)'
                            : undefined,
                      }}
                    />
                    <span>Border Color</span>
                  </button>
                )}
                {allowFill && (
                  <button
                    type="button"
                    onClick={() => setColorTab('fill')}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 text-xs font-semibold rounded transition-colors ${
                      colorTab === 'fill'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <span
                      className="w-3 h-3 rounded-[2px] border border-slate-400 shrink-0"
                      style={{
                        backgroundColor:
                          selectedPreset.fillColor === 'transparent'
                            ? '#FFFFFF'
                            : selectedPreset.fillColor,
                        backgroundImage:
                          selectedPreset.fillColor === 'transparent'
                            ? 'linear-gradient(135deg, transparent 44%, #dc2626 45%, #dc2626 55%, transparent 56%)'
                            : undefined,
                      }}
                    />
                    <span>Fill Color</span>
                  </button>
                )}
                {showTextColor && (
                  <button
                    type="button"
                    onClick={() => setColorTab('text')}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 text-xs font-semibold rounded transition-colors ${
                      colorTab === 'text'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <span
                      className="w-3.5 h-3.5 rounded-[2px] border border-slate-400 flex items-center justify-center text-[9px] font-extrabold leading-none shrink-0"
                      style={{
                        backgroundColor:
                          selectedPresetTextColor.toUpperCase() === '#FFFFFF'
                            ? '#334155'
                            : '#FFFFFF',
                        color: selectedPresetTextColor,
                      }}
                    >
                      {isFormCheckOrRadioTool ? (activeTool === 'form-radio' ? '●' : '✓') : 'A'}
                    </span>
                    <span>{isFormCheckOrRadioTool ? 'Mark Color' : 'Text Color'}</span>
                  </button>
                )}
              </div>
            )}

            {/* Color Controls Block (disabled when locked) */}
            <div className={`space-y-3 ${isLockedPreset ? 'opacity-45 pointer-events-none' : ''}`}>
              {/* 2D Rainbow Color Matrix + Luminosity Slider */}
              <div className="flex items-stretch gap-2.5 h-[132px]">
                <div
                  ref={matrixRef}
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId);
                    handleMatrixPointer(e);
                  }}
                  onPointerMove={(e) => {
                    if (e.buttons === 1) handleMatrixPointer(e);
                  }}
                  style={{
                    backgroundImage:
                      'linear-gradient(to bottom, rgba(128,128,128,0), rgba(128,128,128,1)), linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)',
                  }}
                  className="relative flex-1 rounded border border-slate-300 cursor-crosshair overflow-hidden"
                >
                  <div
                    style={{
                      left: `${(hsl.h / 359) * 100}%`,
                      top: `${100 - hsl.s}%`,
                    }}
                    className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                  >
                    <div className="w-3.5 h-3.5 rounded-full border-2 border-white shadow-[0_0_2px_rgba(0,0,0,0.9)]" />
                  </div>
                </div>

                <div
                  ref={lumRef}
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId);
                    handleLumPointer(e);
                  }}
                  onPointerMove={(e) => {
                    if (e.buttons === 1) handleLumPointer(e);
                  }}
                  style={{
                    backgroundImage: `linear-gradient(to bottom, #ffffff 0%, ${pureSatColor} 50%, #000000 100%)`,
                  }}
                  className="relative w-5 rounded border border-slate-300 cursor-ns-resize shrink-0"
                >
                  <div
                    style={{ top: `${100 - hsl.l}%` }}
                    className="absolute left-[-2px] right-[-2px] h-1.5 -translate-y-1/2 bg-white border border-slate-800 rounded-[1px] shadow pointer-events-none"
                  />
                </div>
              </div>

              {/* Quick Swatches */}
              <div className="grid grid-cols-10 gap-1">
                {SWATCH_GRID.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    disabled={isLockedPreset}
                    onClick={() => {
                      if (isLockedPreset) return;
                      setHsl(hexToHsl(hex));
                      commitColor(hex);
                    }}
                    title={hex}
                    style={{ backgroundColor: hex }}
                    className={`h-5 rounded border transition-transform hover:scale-105 disabled:cursor-not-allowed ${
                      activeColorValue.toUpperCase() === hex
                        ? 'ring-2 ring-blue-600 ring-offset-1 border-white'
                        : 'border-slate-300'
                    }`}
                  />
                ))}
              </div>

              {/* Hex + RGB Inputs + No Fill */}
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <div
                    className="w-8 h-8 rounded border border-slate-300 shrink-0"
                    style={{
                      backgroundColor: isTransparent ? '#ffffff' : activeColorValue,
                      backgroundImage: isTransparent
                        ? 'linear-gradient(135deg, transparent 44%, #dc2626 45%, #dc2626 55%, transparent 56%)'
                        : undefined,
                    }}
                  />
                  <label className="flex-1 flex flex-col gap-0.5 text-[10px] font-medium text-slate-500">
                    <span>Hex</span>
                    <input
                      type="text"
                      disabled={isLockedPreset}
                      value={hexDraft}
                      maxLength={7}
                      onChange={(e) => {
                        if (isLockedPreset) return;
                        const raw = e.target.value;
                        setHexDraft(raw);
                        if (/^#[0-9a-fA-F]{6}$/.test(raw)) {
                          setHsl(hexToHsl(raw));
                          commitColor(raw);
                        }
                      }}
                      onBlur={() => {
                        const trimmed = hexDraft.trim();
                        if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
                          setHexDraft(trimmed.toUpperCase());
                        } else {
                          setHexDraft(effectiveHex);
                        }
                      }}
                      className="w-full px-2 py-1 text-xs font-mono uppercase bg-slate-50 border border-slate-300 rounded text-slate-900 focus:outline-none focus:border-blue-500 disabled:cursor-not-allowed"
                    />
                  </label>

                  {(['r', 'g', 'b'] as const).map((channel) => (
                    <label
                      key={channel}
                      className="w-12 flex flex-col gap-0.5 text-[10px] font-medium text-slate-500 uppercase"
                    >
                      <span>{channel}</span>
                      <input
                        type="number"
                        disabled={isLockedPreset}
                        min={0}
                        max={255}
                        value={rgbDraft[channel]}
                        onChange={(e) => {
                          if (isLockedPreset) return;
                          const nextRgb = { ...rgbDraft, [channel]: e.target.value };
                          setRgbDraft(nextRgb);
                          const r = parseInt(nextRgb.r, 10);
                          const g = parseInt(nextRgb.g, 10);
                          const b = parseInt(nextRgb.b, 10);
                          if ([r, g, b].every((n) => !Number.isNaN(n) && n >= 0 && n <= 255)) {
                            const hex = rgbTupleToHex(r, g, b);
                            setHsl(hexToHsl(hex));
                            commitColor(hex);
                          }
                        }}
                        onBlur={() => {
                          const r = parseInt(rgbDraft.r, 10);
                          const g = parseInt(rgbDraft.g, 10);
                          const b = parseInt(rgbDraft.b, 10);
                          if (![r, g, b].every((n) => !Number.isNaN(n) && n >= 0 && n <= 255)) {
                            const t = hexToRgbTuple(effectiveHex);
                            setRgbDraft({ r: String(t.r), g: String(t.g), b: String(t.b) });
                          }
                        }}
                        className="w-full px-1.5 py-1 text-xs font-mono tabular-nums bg-slate-50 border border-slate-300 rounded text-slate-900 focus:outline-none focus:border-blue-500 disabled:cursor-not-allowed"
                      />
                    </label>
                  ))}
                </div>

                {colorTab === 'border' && allowBorder && allowFill && (
                  <button
                    type="button"
                    disabled={isLockedPreset}
                    onClick={() => commitColor('transparent')}
                    className={`w-full py-1.5 text-xs font-medium rounded border transition-colors disabled:cursor-not-allowed ${
                      isTransparent
                        ? 'bg-blue-50 border-blue-500 text-blue-700'
                        : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    No Border (Transparent)
                  </button>
                )}

                {colorTab === 'fill' && allowFill && !isHighlightTool && (
                  <button
                    type="button"
                    disabled={isLockedPreset}
                    onClick={() => commitColor('transparent')}
                    className={`w-full py-1.5 text-xs font-medium rounded border transition-colors disabled:cursor-not-allowed ${
                      isTransparent
                        ? 'bg-blue-50 border-blue-500 text-blue-700'
                        : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    No Fill (Transparent)
                  </button>
                )}
              </div>

              {/* Opacity Sliders (Standard Tools — scoped to active colorTab) OR Collapsible Advanced Blending (Highlight Tools) */}
              {isHighlightTool ? (
                <div className="pt-2 border-t border-slate-200 space-y-2">
                  <button
                    type="button"
                    disabled={isLockedPreset}
                    onClick={() => setAdvancedBlendingOpen((v) => !v)}
                    className="w-full flex items-center justify-between px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded transition-colors disabled:cursor-not-allowed"
                  >
                    <span className="flex items-center gap-1.5">
                      {advancedBlendingOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                      )}
                      <span>Advanced Blending...</span>
                    </span>
                    <span className="text-[10px] font-mono tabular-nums text-slate-500">
                      {Math.round(selectedPresetFillOpacity * 100)}% /{' '}
                      {Math.round(selectedPresetHighlightTextOpacity * 100)}%
                    </span>
                  </button>

                  {advancedBlendingOpen && (
                    <div className="p-2.5 rounded-md border border-slate-200 bg-slate-50/70 space-y-3">
                      {/* Live Dual-Pass Multiply + Normal Preview */}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                            Live Preview
                          </span>
                          <button
                            type="button"
                            disabled={isLockedPreset}
                            onClick={() => {
                              if (isLockedPreset) return;
                              const presetPatch: Partial<FormatPreset> = {
                                fillOpacity: 1,
                                highlightTextOpacity: 0,
                              };
                              if (!selectedPreset.isCustomName) {
                                presetPatch.name = generatePresetAutoName(
                                  selectedPreset.borderColor,
                                  selectedPreset.fillColor,
                                  1
                                );
                              }
                              onUpdatePreset(selectedPreset.id, presetPatch);
                              if (selectedPreset.id === activePresetId) {
                                onApplyColorsToCurrent({
                                  fillOpacity: 1,
                                  highlightTextOpacity: 0,
                                });
                              }
                            }}
                            className="flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded transition-colors disabled:cursor-not-allowed"
                          >
                            <RotateCcw className="w-2.5 h-2.5" />
                            <span>Reset (100% / 0%)</span>
                          </button>
                        </div>
                        <div
                          data-pdf-paper="true"
                          className="relative h-10 rounded border border-slate-300 bg-white flex items-center justify-center overflow-hidden select-none"
                          style={{ isolation: 'isolate' }}
                        >
                          <span className="text-sm font-semibold tracking-tight text-black">
                            Sample PDF Text
                          </span>
                          {selectedPresetFillOpacity > 0.001 && (
                            <div
                              className="absolute inset-x-4 inset-y-1.5 rounded-[2px] pointer-events-none"
                              style={{
                                backgroundColor: previewHighlightColor,
                                opacity: selectedPresetFillOpacity,
                                mixBlendMode: 'multiply',
                              }}
                            />
                          )}
                          {selectedPresetHighlightTextOpacity > 0.001 && (
                            <div
                              className="absolute inset-x-4 inset-y-1.5 rounded-[2px] pointer-events-none"
                              style={{
                                backgroundColor: previewHighlightColor,
                                opacity: selectedPresetHighlightTextOpacity,
                                mixBlendMode: 'normal',
                              }}
                            />
                          )}
                        </div>
                      </div>

                      {/* Background Opacity Slider (Multiply Pass) */}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] font-medium text-slate-700">
                          <span>Background Opacity</span>
                          <InlineEditableNumber
                            value={Math.round(selectedPresetFillOpacity * 100)}
                            min={0}
                            max={100}
                            decimals={0}
                            suffix="%"
                            disabled={isLockedPreset}
                            ariaLabel="Background Opacity (%)"
                            onChange={(pct) => {
                              if (isLockedPreset) return;
                              const v = Math.round(pct) / 100;
                              const presetPatch: Partial<FormatPreset> = { fillOpacity: v };
                              if (!selectedPreset.isCustomName) {
                                presetPatch.name = generatePresetAutoName(
                                  selectedPreset.borderColor,
                                  selectedPreset.fillColor,
                                  v
                                );
                              }
                              onUpdatePreset(selectedPreset.id, presetPatch);
                              if (selectedPreset.id === activePresetId) {
                                onApplyColorsToCurrent({ fillOpacity: v });
                              }
                            }}
                            className="font-mono tabular-nums text-slate-900 font-semibold w-10 text-right"
                          />
                        </div>
                        <input
                          type="range"
                          disabled={isLockedPreset}
                          aria-label="Background Opacity"
                          min={0}
                          max={1}
                          step={0.05}
                          value={selectedPresetFillOpacity}
                          onChange={(e) => {
                            if (isLockedPreset) return;
                            const v = Number(e.target.value);
                            const presetPatch: Partial<FormatPreset> = { fillOpacity: v };
                            if (!selectedPreset.isCustomName) {
                              presetPatch.name = generatePresetAutoName(
                                selectedPreset.borderColor,
                                selectedPreset.fillColor,
                                v
                              );
                            }
                            onUpdatePreset(selectedPreset.id, presetPatch);
                            if (selectedPreset.id === activePresetId) {
                              onApplyColorsToCurrent({ fillOpacity: v });
                            }
                          }}
                          className="w-full accent-blue-600 h-1.5 cursor-pointer disabled:cursor-not-allowed"
                        />
                        <p className="text-[10px] text-slate-500 leading-snug">
                          Colors paper behind text while keeping black ink sharp.
                        </p>
                      </div>

                      {/* Text Overlay Opacity Slider (Normal Pass) */}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] font-medium text-slate-700">
                          <span>Text Overlay Opacity</span>
                          <InlineEditableNumber
                            value={Math.round(selectedPresetHighlightTextOpacity * 100)}
                            min={0}
                            max={100}
                            decimals={0}
                            suffix="%"
                            disabled={isLockedPreset}
                            ariaLabel="Text Overlay Opacity (%)"
                            onChange={(pct) => {
                              if (isLockedPreset) return;
                              const v = Math.round(pct) / 100;
                              onUpdatePreset(selectedPreset.id, { highlightTextOpacity: v });
                              if (selectedPreset.id === activePresetId) {
                                onApplyColorsToCurrent({ highlightTextOpacity: v });
                              }
                            }}
                            className="font-mono tabular-nums text-slate-900 font-semibold w-10 text-right"
                          />
                        </div>
                        <input
                          type="range"
                          disabled={isLockedPreset}
                          aria-label="Text Overlay Opacity"
                          min={0}
                          max={1}
                          step={0.05}
                          value={selectedPresetHighlightTextOpacity}
                          onChange={(e) => {
                            if (isLockedPreset) return;
                            const v = Number(e.target.value);
                            onUpdatePreset(selectedPreset.id, { highlightTextOpacity: v });
                            if (selectedPreset.id === activePresetId) {
                              onApplyColorsToCurrent({ highlightTextOpacity: v });
                            }
                          }}
                          className="w-full accent-blue-600 h-1.5 cursor-pointer disabled:cursor-not-allowed"
                        />
                        <p className="text-[10px] text-slate-500 leading-snug">
                          Applies a translucent wash on top of text (0% = behind text only; increase to cover/tint text).
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="pt-2 border-t border-slate-200 space-y-2">
                  {colorTab === 'border' && allowBorder && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] font-medium text-slate-700">
                        <span>Border Opacity</span>
                        <InlineEditableNumber
                          value={Math.round((selectedPreset.borderOpacity ?? currentStyle.borderOpacity ?? 1) * 100)}
                          min={0}
                          max={100}
                          decimals={0}
                          suffix="%"
                          disabled={isLockedPreset}
                          ariaLabel="Border Opacity (%)"
                          onChange={(pct) => {
                            if (isLockedPreset) return;
                            const v = Math.round(pct) / 100;
                            onUpdatePreset(selectedPreset.id, { borderOpacity: v });
                            if (selectedPreset.id === activePresetId) {
                              onApplyColorsToCurrent({ borderOpacity: v });
                            }
                          }}
                          className="font-mono tabular-nums text-slate-900 font-semibold w-10 text-right"
                        />
                      </div>
                      <input
                        type="range"
                        disabled={isLockedPreset}
                        aria-label="Border Opacity"
                        min={0}
                        max={1}
                        step={0.05}
                        value={selectedPreset.borderOpacity ?? currentStyle.borderOpacity ?? 1}
                        onChange={(e) => {
                          if (isLockedPreset) return;
                          const v = Number(e.target.value);
                          onUpdatePreset(selectedPreset.id, { borderOpacity: v });
                          if (selectedPreset.id === activePresetId) {
                            onApplyColorsToCurrent({ borderOpacity: v });
                          }
                        }}
                        className="w-full accent-blue-600 h-1.5 cursor-pointer disabled:cursor-not-allowed"
                      />
                    </div>
                  )}

                  {colorTab === 'fill' && allowFill && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] font-medium text-slate-700">
                        <span>Fill Opacity</span>
                        <InlineEditableNumber
                          value={Math.round((selectedPreset.fillOpacity ?? currentStyle.fillOpacity ?? 1) * 100)}
                          min={0}
                          max={100}
                          decimals={0}
                          suffix="%"
                          disabled={isLockedPreset}
                          ariaLabel="Fill Opacity (%)"
                          onChange={(pct) => {
                            if (isLockedPreset) return;
                            const v = Math.round(pct) / 100;
                            const presetPatch: Partial<FormatPreset> = { fillOpacity: v };
                            if (!selectedPreset.isCustomName) {
                              presetPatch.name = generatePresetAutoName(
                                selectedPreset.borderColor,
                                selectedPreset.fillColor,
                                v,
                                showTextColor ? selectedPresetTextColor : undefined
                              );
                            }
                            onUpdatePreset(selectedPreset.id, presetPatch);
                            if (selectedPreset.id === activePresetId) {
                              onApplyColorsToCurrent({ fillOpacity: v });
                            }
                          }}
                          className="font-mono tabular-nums text-slate-900 font-semibold w-10 text-right"
                        />
                      </div>
                      <input
                        type="range"
                        disabled={isLockedPreset}
                        aria-label="Fill Opacity"
                        min={0}
                        max={1}
                        step={0.05}
                        value={selectedPreset.fillOpacity ?? currentStyle.fillOpacity ?? 1}
                        onChange={(e) => {
                          if (isLockedPreset) return;
                          const v = Number(e.target.value);
                          const presetPatch: Partial<FormatPreset> = { fillOpacity: v };
                          if (!selectedPreset.isCustomName) {
                            presetPatch.name = generatePresetAutoName(
                              selectedPreset.borderColor,
                              selectedPreset.fillColor,
                              v,
                              showTextColor ? selectedPresetTextColor : undefined
                            );
                          }
                          onUpdatePreset(selectedPreset.id, presetPatch);
                          if (selectedPreset.id === activePresetId) {
                            onApplyColorsToCurrent({ fillOpacity: v });
                          }
                        }}
                        className="w-full accent-blue-600 h-1.5 cursor-pointer disabled:cursor-not-allowed"
                      />
                    </div>
                  )}

                  {colorTab === 'text' && showTextColor && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] font-medium text-slate-700">
                        <span>{isFormCheckOrRadioTool ? 'Mark Opacity' : 'Text Opacity'}</span>
                        <InlineEditableNumber
                          value={Math.round(selectedPresetTextOpacity * 100)}
                          min={0}
                          max={100}
                          decimals={0}
                          suffix="%"
                          disabled={isLockedPreset}
                          ariaLabel={isFormCheckOrRadioTool ? 'Mark Opacity (%)' : 'Text Opacity (%)'}
                          onChange={(pct) => {
                            if (isLockedPreset) return;
                            const v = Math.round(pct) / 100;
                            onUpdatePreset(selectedPreset.id, { textOpacity: v });
                            if (selectedPreset.id === activePresetId) {
                              onApplyColorsToCurrent({ textOpacity: v });
                            }
                          }}
                          className="font-mono tabular-nums text-slate-900 font-semibold w-10 text-right"
                        />
                      </div>
                      <input
                        type="range"
                        disabled={isLockedPreset}
                        aria-label={isFormCheckOrRadioTool ? 'Mark Opacity' : 'Text Opacity'}
                        min={0}
                        max={1}
                        step={0.05}
                        value={selectedPresetTextOpacity}
                        onChange={(e) => {
                          if (isLockedPreset) return;
                          const v = Number(e.target.value);
                          onUpdatePreset(selectedPreset.id, { textOpacity: v });
                          if (selectedPreset.id === activePresetId) {
                            onApplyColorsToCurrent({ textOpacity: v });
                          }
                        }}
                        className="w-full accent-blue-600 h-1.5 cursor-pointer disabled:cursor-not-allowed"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Preset Override Mechanics Checkbox + Configure Button (hidden for Highlight tools) */}
            {!isHighlightTool && toolDescriptors.length > 0 && (
              <div
                className={`pt-2 border-t border-slate-200 space-y-2 ${
                  isLockedPreset ? 'opacity-45 pointer-events-none' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={isLockedPreset}
                      checked={selectedPreset.saveMoreOptions}
                      onChange={(e) => {
                        if (isLockedPreset) return;
                        const checked = e.target.checked;
                        if (checked) {
                          const allKeys = toolDescriptors.map((d) => d.key);
                          const nextValues: Partial<AnnotationStyle> = {};
                          allKeys.forEach((k) => {
                            (nextValues as Record<string, unknown>)[k] = getCurrentOverrideFallback(k);
                          });
                          onUpdatePreset(selectedPreset.id, {
                            saveMoreOptions: true,
                            overrideKeys: allKeys,
                            overrideValues: nextValues,
                          });
                          setExpandedOverrides(true);
                        } else {
                          onUpdatePreset(selectedPreset.id, { saveMoreOptions: false });
                          setExpandedOverrides(false);
                        }
                      }}
                      className="w-4 h-4 accent-blue-600 rounded"
                    />
                    <span>Save more options to this preset</span>
                  </label>

                  <button
                    type="button"
                    disabled={isLockedPreset || !selectedPreset.saveMoreOptions}
                    onClick={() => {
                      if (expandedOverrides) {
                        cleanupEmptyOverridesIfNeeded();
                        setExpandedOverrides(false);
                      } else {
                        setExpandedOverrides(true);
                      }
                    }}
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded border transition-colors whitespace-nowrap ${
                      isLockedPreset || !selectedPreset.saveMoreOptions
                        ? 'opacity-40 cursor-not-allowed bg-slate-100 border-slate-200 text-slate-400'
                        : expandedOverrides
                        ? 'bg-slate-200/80 border-slate-300 text-slate-800 hover:bg-slate-200'
                        : 'bg-slate-100 border-slate-300 text-slate-700 hover:bg-slate-200/70'
                    }`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    <span>{expandedOverrides ? 'Hide Options' : 'Preset Options...'}</span>
                  </button>
                </div>
                <p className="text-[11px] text-slate-500 leading-snug">
                  When checked, this preset can override tool format settings.
                </p>
              </div>
            )}
          </div>

          <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-2.5 border-t border-slate-200 bg-slate-50">
            {selectedPreset.id !== activePresetId ? (
              <button
                type="button"
                onClick={() => onSelectPreset(selectedPreset.id)}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded transition-colors"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{hasSelection ? 'Apply to Selection' : 'Set as Active'}</span>
              </button>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={handleCloseModal}
              className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 border border-blue-600 rounded transition-colors"
            >
              Close
            </button>
          </div>
        </div>

        {/* Right / Expanded Preset Override Submenu */}
        {showOverridesDrawer && (
          <div className="flex-1 flex flex-col bg-slate-50/40 min-w-0 min-h-0">
            <div
              onPointerDown={handleHeaderPointerDown}
              className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50 cursor-grab active:cursor-grabbing select-none"
            >
              <div className="min-w-0">
                <h4 className="text-sm font-semibold text-slate-900 truncate">
                  Override Settings — {selectedPreset.name}
                </h4>
                <p className="text-[11px] text-slate-500 capitalize">
                  Active tool scope: {activeTool ? formatToolOrTypeLabel(activeTool) : 'All tools'}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={handleCloseModal}
                className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-200/70"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Check All / Uncheck All & Capture Current bar */}
            <div className="shrink-0 px-4 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={isLockedPreset}
                onClick={() => {
                  if (isLockedPreset) return;
                  if (allVisibleOverridesChecked) {
                    onUpdatePreset(selectedPreset.id, {
                      overrideKeys: [],
                    });
                  } else {
                    const allKeys = toolDescriptors.map((d) => d.key);
                    const nextValues: Partial<AnnotationStyle> = {
                      ...selectedPreset.overrideValues,
                    };
                    PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS.forEach((k) => {
                      delete nextValues[k];
                    });
                    allKeys.forEach((k) => {
                      if (nextValues[k] === undefined) {
                        (nextValues as Record<string, unknown>)[k] = getCurrentOverrideFallback(k);
                      }
                    });
                    onUpdatePreset(selectedPreset.id, {
                      overrideKeys: allKeys,
                      overrideValues: nextValues,
                    });
                  }
                }}
                className="px-2 py-1 text-[11px] font-medium bg-white border border-slate-300 rounded text-slate-700 hover:bg-slate-100 whitespace-nowrap transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {allVisibleOverridesChecked ? 'Uncheck All' : 'Check All'}
              </button>
              <button
                type="button"
                disabled={isLockedPreset}
                onClick={() => {
                  if (isLockedPreset) return;
                  const keys = toolDescriptors.map((d) => d.key);
                  const captured: Partial<AnnotationStyle> = {};
                  keys.forEach((k) => {
                    (captured as Record<string, unknown>)[k] = getCurrentOverrideFallback(k);
                  });
                  const cleanExistingKeys = selectedPreset.overrideKeys.filter(
                    (k) => !PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS.has(k) && visibleDescriptorKeySet.has(k)
                  );
                  const nextValues: Partial<AnnotationStyle> = {
                    ...selectedPreset.overrideValues,
                    ...captured,
                  };
                  PRESET_TOP_LEVEL_COLOR_OPACITY_KEYS.forEach((k) => {
                    delete nextValues[k];
                  });
                  onUpdatePreset(selectedPreset.id, {
                    overrideKeys: cleanExistingKeys.length > 0 ? cleanExistingKeys : keys,
                    overrideValues: nextValues,
                  });
                }}
                className="px-2 py-1 text-[11px] font-medium bg-white border border-slate-300 rounded text-slate-700 hover:bg-slate-100 whitespace-nowrap transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Capture Current
              </button>
            </div>

            {/* List of all non-color settings available for the active tool */}
            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-1.5">
              {toolDescriptors.map((desc) => {
                const isChecked = selectedPreset.overrideKeys.includes(desc.key);
                return (
                  <div
                    key={desc.key}
                    className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border transition-colors ${
                      isChecked
                        ? 'bg-white border-blue-300 shadow-2xs'
                        : 'bg-slate-50/60 border-slate-200/80 text-slate-500'
                    }`}
                  >
                    <label className="flex items-center gap-2 text-xs cursor-pointer flex-1 min-w-0">
                      <input
                        type="checkbox"
                        disabled={isLockedPreset}
                        checked={isChecked}
                        onChange={() => toggleOverrideKey(desc.key)}
                        className="w-3.5 h-3.5 accent-blue-600 rounded shrink-0"
                      />
                      <span className={`truncate ${isChecked ? 'font-medium text-slate-900' : ''}`}>
                        {desc.label}
                      </span>
                    </label>
                    <div className={isChecked ? '' : 'opacity-45 pointer-events-none'}>
                      {renderOverrideControl(desc.key)}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="shrink-0 px-4 py-2 border-t border-slate-200 bg-white text-[11px] text-slate-500 flex items-center justify-between">
              <span>Unchecked settings inherit from the ribbon.</span>
              <span className="font-mono tabular-nums text-slate-700">
                {checkedVisibleOverrideKeys.length} overridden
              </span>
            </div>
          </div>
        )}
        <UiSnapTouchSeams touchingEdges={modalTouchingEdges} />
        <ModalResizeHandles
          onResizePointerDown={handleResizePointerDown}
          onDoubleClickReset={resetSize}
          label="Resize Color & Preset Studio"
        />
        </div>
        );
      }}
    </OverlayPortal>
  );
};
