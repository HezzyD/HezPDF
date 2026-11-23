import React, { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { OverlayPortal } from '../utils/uiStacking';

interface MsPaintColorPickerProps {
  value: string;
  presets: string[];
  allowTransparent?: boolean;
  label: string;
  onChange: (hexOrTransparent: string) => void;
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
    return { h: 55, s: 100, l: 50 };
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

export const MsPaintColorPicker: React.FC<MsPaintColorPickerProps> = ({
  value,
  presets,
  allowTransparent,
  label,
  onChange,
}) => {
  const [open, setOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const pickerOverlayId = `mspaint-color-picker-${useId()}`;
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const matrixRef = useRef<HTMLDivElement | null>(null);
  const lumRef = useRef<HTMLDivElement | null>(null);

  const initialHsl = value && value !== 'transparent' ? hexToHsl(value) : { h: 55, s: 100, l: 50 };
  const [hsl, setHsl] = useState<{ h: number; s: number; l: number }>(initialHsl);
  const [hexDraft, setHexDraft] = useState<string>(
    value === 'transparent' ? '#FFED00' : value.toUpperCase()
  );

  // Sync internal HSL when external selected annotation/tool value changes
  useEffect(() => {
    if (value && value !== 'transparent') {
      const parsed = hexToHsl(value);
      setHsl(parsed);
      setHexDraft(value.toUpperCase());
    }
  }, [value]);

  // Outside click / Escape closes popover
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!wrapRef.current?.contains(target) && !popoverRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const toggleOpen = () => {
    if (!open && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      setPopoverPos({
        top: rect.bottom + 6,
        left: Math.min(rect.left, window.innerWidth - 278),
      });
    }
    setOpen((v) => !v);
  };

  const commitHsl = (nextHsl: { h: number; s: number; l: number }) => {
    setHsl(nextHsl);
    const hex = hslToHex(nextHsl.h, nextHsl.s, nextHsl.l);
    setHexDraft(hex);
    onChange(hex);
  };

  const handleMatrixPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = matrixRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const nx = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    const ny = clamp((e.clientY - rect.top) / rect.height, 0, 1);
    const nextH = Math.round(nx * 359);
    const nextS = Math.round((1 - ny) * 100);
    // Keep L away from pure 0/100 if user picks on the color matrix while previously pure black/white
    const nextL = hsl.l <= 2 || hsl.l >= 98 ? 50 : hsl.l;
    commitHsl({ h: nextH, s: nextS, l: nextL });
  };

  const handleLumPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = lumRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ny = clamp((e.clientY - rect.top) / rect.height, 0, 1);
    const nextL = Math.round((1 - ny) * 100);
    commitHsl({ ...hsl, l: nextL });
  };

  const isTransparent = value === 'transparent';
  const pureSatColor = `hsl(${hsl.h}, ${hsl.s}%, 50%)`;

  return (
    <div ref={wrapRef} className="relative flex items-center gap-1">
      {/* Quick Preset Swatches */}
      {presets.map((c) => (
        <button
          key={c}
          type="button"
          onClick={() => onChange(c)}
          title={c === 'transparent' ? 'No Fill' : `Color ${c}`}
          className={`w-5 h-5 rounded border text-[9px] flex items-center justify-center transition-transform shrink-0 ${
            value.toLowerCase() === c.toLowerCase()
              ? 'ring-2 ring-blue-600 ring-offset-1 scale-105'
              : 'border-slate-300 hover:scale-105'
          }`}
          style={{
            backgroundColor: c === 'transparent' ? '#ffffff' : c,
          }}
        >
          {c === 'transparent' ? '∅' : ''}
        </button>
      ))}

      {/* Custom MS Paint Color Picker Trigger */}
      <button
        ref={triggerRef}
        type="button"
        onClick={toggleOpen}
        title={`Custom ${label} Picker`}
        className={`flex items-center gap-1 px-1.5 h-5 rounded border text-[10px] font-medium transition-colors shrink-0 ${
          open
            ? 'bg-blue-50 border-blue-500 text-blue-700'
            : 'bg-slate-50 border-slate-300 text-slate-700 hover:bg-slate-100'
        }`}
      >
        <span
          className="w-3 h-3 rounded-[2px] border border-slate-400/80 shrink-0"
          style={{
            backgroundColor: isTransparent ? '#ffffff' : value,
            backgroundImage: isTransparent
              ? 'linear-gradient(135deg, transparent 44%, #dc2626 45%, #dc2626 55%, transparent 56%)'
              : undefined,
          }}
        />
        <ChevronDown className="w-3 h-3 text-slate-500" />
      </button>

      {/* MS Paint Style Color Picker Popover */}
      <OverlayPortal id={pickerOverlayId} open={open}>
        {({ zIndex, bringToFront }) => (
          <div
            ref={popoverRef}
            onPointerDownCapture={bringToFront}
            style={{ top: popoverPos.top, left: popoverPos.left, zIndex }}
            className="fixed w-[264px] bg-white border border-slate-200 rounded-md shadow-2xl p-3 space-y-2.5 select-none"
          >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-800">{label}</span>
            <span className="text-[10px] font-mono text-slate-400">HSL Color Matrix</span>
          </div>

          {/* 2D Rainbow Matrix + Vertical Luminosity Slider */}
          <div className="flex items-stretch gap-2.5 h-[148px]">
            {/* 2D Rainbow Gradient Matrix: X = Hue (0..360), Y = Saturation (100% -> 0% neutral) */}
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
              {/* Crosshair */}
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

            {/* Vertical White -> Color -> Black Luminosity Slider */}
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

          {/* Preview + Hex Input + No Fill */}
          <div className="flex items-center gap-2 pt-0.5">
            <div
              className="w-7 h-7 rounded border border-slate-300 shrink-0"
              style={{
                backgroundColor: isTransparent ? '#ffffff' : value,
                backgroundImage: isTransparent
                  ? 'linear-gradient(135deg, transparent 44%, #dc2626 45%, #dc2626 55%, transparent 56%)'
                  : undefined,
              }}
              title="Active color preview"
            />
            <input
              type="text"
              value={hexDraft}
              maxLength={7}
              onChange={(e) => {
                const raw = e.target.value;
                setHexDraft(raw);
                if (/^#[0-9a-fA-F]{6}$/.test(raw)) {
                  setHsl(hexToHsl(raw));
                  onChange(raw.toUpperCase());
                }
              }}
              className="flex-1 min-w-0 px-2 py-1 text-xs font-mono uppercase bg-slate-50 border border-slate-300 rounded text-slate-900 focus:outline-none focus:border-blue-500"
              aria-label="Hex color code"
            />
            {allowTransparent && (
              <button
                type="button"
                onClick={() => {
                  onChange('transparent');
                  setOpen(false);
                }}
                className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors ${
                  isTransparent
                    ? 'bg-blue-50 border-blue-500 text-blue-700'
                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                }`}
              >
                No Fill
              </button>
            )}
          </div>
        </div>
        )}
      </OverlayPortal>
    </div>
  );
};
