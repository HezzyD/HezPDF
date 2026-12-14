import React, { useEffect, useState } from 'react';
import { FilePlus2, RectangleHorizontal, RectangleVertical, X } from 'lucide-react';
import { OverlayPortal } from '../utils/uiStacking';

export type PageSizePresetId = 'letter' | 'legal' | 'tabloid' | 'a4' | 'a3' | 'custom';
export type PageOrientation = 'portrait' | 'landscape';

interface PageSizePreset {
  id: Exclude<PageSizePresetId, 'custom'>;
  label: string;
  portraitWidthPt: number;
  portraitHeightPt: number;
}

const PAGE_SIZE_PRESETS: PageSizePreset[] = [
  { id: 'letter', label: 'Letter (8.5 × 11 in)', portraitWidthPt: 612, portraitHeightPt: 792 },
  { id: 'legal', label: 'Legal (8.5 × 14 in)', portraitWidthPt: 612, portraitHeightPt: 1008 },
  { id: 'tabloid', label: 'Tabloid (11 × 17 in)', portraitWidthPt: 792, portraitHeightPt: 1224 },
  { id: 'a4', label: 'A4 (210 × 297 mm)', portraitWidthPt: 595.28, portraitHeightPt: 841.89 },
  { id: 'a3', label: 'A3 (297 × 420 mm)', portraitWidthPt: 841.89, portraitHeightPt: 1190.55 },
];

const PT_PER_INCH = 72;

function detectPresetAndOrientation(
  widthPt: number,
  heightPt: number
): { preset: PageSizePresetId; orientation: PageOrientation } {
  const orientation: PageOrientation = widthPt > heightPt + 1 ? 'landscape' : 'portrait';
  const shortSide = Math.min(widthPt, heightPt);
  const longSide = Math.max(widthPt, heightPt);

  for (const preset of PAGE_SIZE_PRESETS) {
    if (
      Math.abs(shortSide - preset.portraitWidthPt) <= 1.5 &&
      Math.abs(longSide - preset.portraitHeightPt) <= 1.5
    ) {
      return { preset: preset.id, orientation };
    }
  }
  return { preset: 'custom', orientation };
}

function resolveDimensionsForPreset(
  presetId: Exclude<PageSizePresetId, 'custom'>,
  orientation: PageOrientation
): { widthPt: number; heightPt: number } {
  const preset = PAGE_SIZE_PRESETS.find((p) => p.id === presetId) ?? PAGE_SIZE_PRESETS[0];
  return orientation === 'landscape'
    ? { widthPt: preset.portraitHeightPt, heightPt: preset.portraitWidthPt }
    : { widthPt: preset.portraitWidthPt, heightPt: preset.portraitHeightPt };
}

function formatInches(pt: number): string {
  const inches = pt / PT_PER_INCH;
  return Number(inches.toFixed(2)).toString();
}

export interface BlankPageSetupPanelProps {
  open: boolean;
  tabId: string;
  currentPage: number;
  numPages: number;
  pageWidthPt: number;
  pageHeightPt: number;
  isBusy?: boolean;
  onResizePage: (pageNumber: number, widthPt: number, heightPt: number) => void | Promise<unknown>;
  onAddPage: (widthPt: number, heightPt: number) => void | Promise<unknown>;
  onClose: () => void;
}

export const BlankPageSetupPanel: React.FC<BlankPageSetupPanelProps> = ({
  open,
  tabId,
  currentPage,
  numPages,
  pageWidthPt,
  pageHeightPt,
  isBusy = false,
  onResizePage,
  onAddPage,
  onClose,
}) => {
  const initial = detectPresetAndOrientation(pageWidthPt, pageHeightPt);
  const [presetId, setPresetId] = useState<PageSizePresetId>(initial.preset);
  const [orientation, setOrientation] = useState<PageOrientation>(initial.orientation);
  const [customWidthIn, setCustomWidthIn] = useState<string>(() => formatInches(pageWidthPt));
  const [customHeightIn, setCustomHeightIn] = useState<string>(() => formatInches(pageHeightPt));
  const [customError, setCustomError] = useState<string | null>(null);

  useEffect(() => {
    const detected = detectPresetAndOrientation(pageWidthPt, pageHeightPt);
    setPresetId(detected.preset);
    setOrientation(detected.orientation);
    setCustomWidthIn(formatInches(pageWidthPt));
    setCustomHeightIn(formatInches(pageHeightPt));
    setCustomError(null);
  }, [tabId, currentPage, pageWidthPt, pageHeightPt]);

  const parseCustomDimensionsPt = (): { widthPt: number; heightPt: number } | null => {
    const wIn = parseFloat(customWidthIn);
    const hIn = parseFloat(customHeightIn);
    if (!Number.isFinite(wIn) || !Number.isFinite(hIn) || wIn < 1 || hIn < 1 || wIn > 200 || hIn > 200) {
      setCustomError('Enter 1–200 in');
      return null;
    }
    setCustomError(null);
    return {
      widthPt: Math.round(wIn * PT_PER_INCH * 100) / 100,
      heightPt: Math.round(hIn * PT_PER_INCH * 100) / 100,
    };
  };

  const handlePresetChange = (nextPreset: PageSizePresetId) => {
    setPresetId(nextPreset);
    setCustomError(null);
    if (nextPreset === 'custom') {
      setCustomWidthIn(formatInches(pageWidthPt));
      setCustomHeightIn(formatInches(pageHeightPt));
      return;
    }
    const { widthPt, heightPt } = resolveDimensionsForPreset(nextPreset, orientation);
    setCustomWidthIn(formatInches(widthPt));
    setCustomHeightIn(formatInches(heightPt));
    void onResizePage(currentPage, widthPt, heightPt);
  };

  const handleOrientationChange = (nextOrientation: PageOrientation) => {
    if (nextOrientation === orientation) return;
    setOrientation(nextOrientation);
    setCustomError(null);

    if (presetId !== 'custom') {
      const { widthPt, heightPt } = resolveDimensionsForPreset(presetId, nextOrientation);
      setCustomWidthIn(formatInches(widthPt));
      setCustomHeightIn(formatInches(heightPt));
      void onResizePage(currentPage, widthPt, heightPt);
      return;
    }

    const parsed = parseCustomDimensionsPt();
    const baseW = parsed ? parsed.widthPt : pageWidthPt;
    const baseH = parsed ? parsed.heightPt : pageHeightPt;
    const shortSide = Math.min(baseW, baseH);
    const longSide = Math.max(baseW, baseH);
    const targetW = nextOrientation === 'landscape' ? longSide : shortSide;
    const targetH = nextOrientation === 'landscape' ? shortSide : longSide;
    setCustomWidthIn(formatInches(targetW));
    setCustomHeightIn(formatInches(targetH));
    void onResizePage(currentPage, targetW, targetH);
  };

  const handleApplyCustom = () => {
    const parsed = parseCustomDimensionsPt();
    if (!parsed) return;
    const nextOrient: PageOrientation = parsed.widthPt > parsed.heightPt + 1 ? 'landscape' : 'portrait';
    setOrientation(nextOrient);
    void onResizePage(currentPage, parsed.widthPt, parsed.heightPt);
  };

  const handleAddPageClick = () => {
    if (presetId !== 'custom') {
      const { widthPt, heightPt } = resolveDimensionsForPreset(presetId, orientation);
      void onAddPage(widthPt, heightPt);
      return;
    }
    const parsed = parseCustomDimensionsPt();
    if (parsed) {
      void onAddPage(parsed.widthPt, parsed.heightPt);
    } else {
      void onAddPage(pageWidthPt, pageHeightPt);
    }
  };

  return (
    <OverlayPortal id={`blank-page-setup-${tabId}`} open={open}>
      {({ zIndex, bringToFront }) => (
        <div
          onPointerDownCapture={bringToFront}
          onMouseDown={(e) => e.stopPropagation()}
          style={{ zIndex }}
          className="fixed right-6 bottom-6 w-[264px] rounded-xl border border-slate-200 bg-white/95 backdrop-blur-sm shadow-xl text-slate-800 select-none"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-slate-100">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-semibold text-slate-900 tracking-tight">
                Page Setup
              </span>
              <span className="text-[10px] font-medium text-slate-400 tabular-nums">
                Page {currentPage} of {Math.max(1, numPages)}
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              title="Close Page Setup"
              aria-label="Close Page Setup"
              className="p-1 -mr-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Body */}
          <div className="px-3.5 py-3 space-y-3">
            {/* Page Size Preset */}
            <div className="space-y-1">
              <label
                htmlFor={`page-setup-size-${tabId}`}
                className="block text-[11px] font-medium text-slate-600"
              >
                Page Size
              </label>
              <select
                id={`page-setup-size-${tabId}`}
                value={presetId}
                disabled={isBusy}
                onChange={(e) => handlePresetChange(e.target.value as PageSizePresetId)}
                className="w-full px-2.5 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-500 disabled:opacity-50"
              >
                {PAGE_SIZE_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.label}
                  </option>
                ))}
                <option value="custom">Custom (inches)</option>
              </select>
            </div>

            {/* Custom Width × Height Inputs */}
            {presetId === 'custom' && (
              <div className="space-y-1.5 p-2 rounded-lg bg-slate-50 border border-slate-200/80">
                <div className="flex items-end gap-1.5">
                  <label className="flex-1 min-w-0">
                    <span className="block text-[10px] font-medium text-slate-500 mb-0.5">
                      W (in)
                    </span>
                    <input
                      type="number"
                      step="0.1"
                      min={1}
                      max={200}
                      disabled={isBusy}
                      value={customWidthIn}
                      onChange={(e) => {
                        setCustomWidthIn(e.target.value);
                        setCustomError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleApplyCustom();
                        }
                      }}
                      className="w-full px-2 py-1 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                    />
                  </label>
                  <span className="pb-1.5 text-[11px] text-slate-400">×</span>
                  <label className="flex-1 min-w-0">
                    <span className="block text-[10px] font-medium text-slate-500 mb-0.5">
                      H (in)
                    </span>
                    <input
                      type="number"
                      step="0.1"
                      min={1}
                      max={200}
                      disabled={isBusy}
                      value={customHeightIn}
                      onChange={(e) => {
                        setCustomHeightIn(e.target.value);
                        setCustomError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleApplyCustom();
                        }
                      }}
                      className="w-full px-2 py-1 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-500"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={handleApplyCustom}
                    className="px-2.5 py-1 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded transition-colors disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    Apply
                  </button>
                </div>
                {customError && (
                  <div className="text-[10px] text-red-600 font-medium">{customError}</div>
                )}
              </div>
            )}

            {/* Orientation Toggle */}
            <div className="space-y-1">
              <span className="block text-[11px] font-medium text-slate-600">Orientation</span>
              <div className="grid grid-cols-2 gap-1 p-0.5 rounded-md bg-slate-100 border border-slate-200/80">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleOrientationChange('portrait')}
                  className={`flex items-center justify-center gap-1.5 py-1.5 px-2 text-xs font-medium rounded transition-colors cursor-pointer disabled:opacity-50 ${
                    orientation === 'portrait'
                      ? 'bg-white text-blue-700 shadow-xs border border-slate-200/80'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <RectangleVertical className="w-3.5 h-3.5 shrink-0" />
                  <span>Portrait</span>
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleOrientationChange('landscape')}
                  className={`flex items-center justify-center gap-1.5 py-1.5 px-2 text-xs font-medium rounded transition-colors cursor-pointer disabled:opacity-50 ${
                    orientation === 'landscape'
                      ? 'bg-white text-blue-700 shadow-xs border border-slate-200/80'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <RectangleHorizontal className="w-3.5 h-3.5 shrink-0" />
                  <span>Landscape</span>
                </button>
              </div>
            </div>

            {/* Add Another Page */}
            <div className="pt-1 border-t border-slate-100">
              <button
                type="button"
                disabled={isBusy}
                onClick={handleAddPageClick}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 hover:border-blue-300 border border-slate-300 rounded-md transition-colors disabled:opacity-50 cursor-pointer"
              >
                <FilePlus2 className="w-3.5 h-3.5 shrink-0" />
                <span>+ Add Page</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </OverlayPortal>
  );
};
