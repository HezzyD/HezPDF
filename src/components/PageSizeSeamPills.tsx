import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  PageSizeOrientationMode,
  PageSizePillPosition,
  PageSizePillPrefs,
} from '../utils/pageSizeFormat';
import { OverlayPortal } from '../utils/uiStacking';

export interface PageSizeSeamRowProps {
  seamKey: string;
  variant: 'top' | 'between' | 'bottom';
  /** True when the page list container uses compact px-2 (fit-width) instead of p-12 */
  compactHorizontalPadding: boolean;
  position: PageSizePillPosition;
  /** Label for the page above the seam (Page i in 'between', or last page in 'bottom') */
  topLabel?: string;
  /** Label for the page below the seam (Page i+1 in 'between', or Page 1 in 'top') */
  bottomLabel?: string;
  topPageNumber?: number;
  bottomPageNumber?: number;
  activePillId?: string | null;
  onPillClick: (anchorRect: DOMRect, pillId: string) => void;
}

const PILL_BASE_CLASS =
  'group relative pointer-events-auto inline-flex h-[18px] items-center rounded-full border px-2.5 text-[10pt] leading-[1.15] font-medium tabular-nums select-none whitespace-nowrap transition-colors cursor-pointer';

const PILL_IDLE_CLASS =
  'bg-white text-slate-700 border-slate-300 hover:bg-slate-50 hover:text-slate-900 hover:border-slate-400 drop-shadow-[0_1px_1.5px_rgba(15,23,42,0.14)]';

const PILL_ACTIVE_CLASS =
  'bg-blue-50 text-blue-800 border-blue-400 drop-shadow-[0_1px_2px_rgba(37,99,235,0.22)]';

const POINTER_BASE_CLASS =
  'pointer-events-none absolute left-1/2 h-[7px] w-[7px] -translate-x-1/2 rotate-45 transition-colors';

const POINTER_IDLE_CLASS =
  'bg-white border-slate-300 group-hover:bg-slate-50 group-hover:border-slate-400';

const POINTER_ACTIVE_CLASS = 'bg-blue-50 border-blue-400';

interface PageSizePointerPillProps {
  direction: 'up' | 'down';
  label: string;
  pageNumber?: number;
  pillId: string;
  isActive: boolean;
  onPillClick: (anchorRect: DOMRect, pillId: string) => void;
  className?: string;
}

const PageSizePointerPill: React.FC<PageSizePointerPillProps> = ({
  direction,
  label,
  pageNumber,
  pillId,
  isActive,
  onPillClick,
  className = '',
}) => {
  const stopEvent = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  const pointerDirectionClass =
    direction === 'up'
      ? '-top-[4px] border-t border-l'
      : '-bottom-[4px] border-b border-r';

  return (
    <button
      type="button"
      data-page-size-pill="true"
      data-page-size-pill-id={pillId}
      data-page-size-pointer={direction}
      onPointerDown={stopEvent}
      onMouseDown={stopEvent}
      onClick={(e) => {
        e.stopPropagation();
        onPillClick(e.currentTarget.getBoundingClientRect(), pillId);
      }}
      title={
        pageNumber
          ? `Page ${pageNumber}: ${label} — Click for display options`
          : `${label} — Click for display options`
      }
      aria-label={
        pageNumber
          ? `Page ${pageNumber} size ${label}. Open page size indicator options.`
          : `Page size ${label}. Open page size indicator options.`
      }
      aria-expanded={isActive}
      className={`${PILL_BASE_CLASS} ${isActive ? PILL_ACTIVE_CLASS : PILL_IDLE_CLASS} ${className}`}
    >
      <span
        aria-hidden="true"
        data-page-size-pill-arrow="true"
        className={`${POINTER_BASE_CLASS} ${pointerDirectionClass} ${
          isActive ? POINTER_ACTIVE_CLASS : POINTER_IDLE_CLASS
        }`}
      />
      <span className="relative z-10">{label}</span>
    </button>
  );
};

export const PageSizeSeamRow: React.FC<PageSizeSeamRowProps> = React.memo(
  ({
    seamKey,
    variant,
    compactHorizontalPadding,
    position,
    topLabel,
    bottomLabel,
    topPageNumber,
    bottomPageNumber,
    activePillId = null,
    onPillClick,
  }) => {
    const rowGeometryClass =
      variant === 'between'
        ? 'h-[24px] -my-6 items-stretch'
        : variant === 'top'
        ? 'h-0 -mb-6 items-end'
        : 'h-[24px] -mt-6 items-start';

    const horizontalBleedClass = compactHorizontalPadding ? '-mx-2' : '-mx-12';

    const alignClass =
      position === 'center'
        ? 'justify-center'
        : position === 'right'
        ? 'justify-end'
        : 'justify-start';

    const topPillId = `${seamKey}:top`;
    const bottomPillId = `${seamKey}:bottom`;

    return (
      <div
        data-page-size-seam={seamKey}
        className={`relative sticky left-0 z-20 self-stretch shrink-0 flex pointer-events-none px-3 ${rowGeometryClass} ${horizontalBleedClass} ${alignClass}`}
      >
        {variant === 'between' ? (
          <div className="inline-flex h-full items-stretch gap-2">
            {topLabel && (
              <PageSizePointerPill
                direction="up"
                label={topLabel}
                pageNumber={topPageNumber}
                pillId={topPillId}
                isActive={activePillId === topPillId}
                onPillClick={onPillClick}
                className="self-start mt-1"
              />
            )}
            {bottomLabel && (
              <PageSizePointerPill
                direction="down"
                label={bottomLabel}
                pageNumber={bottomPageNumber}
                pillId={bottomPillId}
                isActive={activePillId === bottomPillId}
                onPillClick={onPillClick}
                className="self-end mb-1"
              />
            )}
          </div>
        ) : variant === 'top' ? (
          bottomLabel ? (
            <PageSizePointerPill
              direction="down"
              label={bottomLabel}
              pageNumber={bottomPageNumber}
              pillId={bottomPillId}
              isActive={activePillId === bottomPillId}
              onPillClick={onPillClick}
              className="mb-1"
            />
          ) : null
        ) : topLabel ? (
          <PageSizePointerPill
            direction="up"
            label={topLabel}
            pageNumber={topPageNumber}
            pillId={topPillId}
            isActive={activePillId === topPillId}
            onPillClick={onPillClick}
            className="mt-1"
          />
        ) : null}
      </div>
    );
  }
);

PageSizeSeamRow.displayName = 'PageSizeSeamRow';

export interface PageSizePillPopoverProps {
  anchorRect: DOMRect | null;
  prefs: PageSizePillPrefs;
  onChangePrefs: (patch: Partial<PageSizePillPrefs>) => void;
  onClose: () => void;
}

const ORIENTATION_OPTIONS: ReadonlyArray<{
  value: PageSizeOrientationMode;
  label: string;
}> = [
  { value: 'letter-legal-landscape', label: 'Landscape on Letter & Legal' },
  { value: 'landscape-only', label: 'Landscape only' },
  { value: 'always', label: 'Always (Portrait / Landscape)' },
  { value: 'off', label: 'Off' },
];

const POSITION_OPTIONS: ReadonlyArray<{
  value: PageSizePillPosition;
  label: string;
}> = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Center' },
  { value: 'right', label: 'Right' },
];

const VIEWPORT_MARGIN = 8;
const POPOVER_GAP = 6;

export const PageSizePillPopover: React.FC<PageSizePillPopoverProps> = ({
  anchorRect,
  prefs,
  onChangePrefs,
  onClose,
}) => {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!anchorRect) {
      setCoords(null);
      return;
    }

    const computeCoords = () => {
      const el = popoverRef.current;
      const popW = el ? el.offsetWidth : 244;
      const popH = el ? el.offsetHeight : 284;
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      let left = anchorRect.left;
      if (left + popW > vw - VIEWPORT_MARGIN) {
        left = anchorRect.right - popW;
      }
      left = Math.max(VIEWPORT_MARGIN, Math.min(vw - popW - VIEWPORT_MARGIN, left));

      let top = anchorRect.bottom + POPOVER_GAP;
      if (top + popH > vh - VIEWPORT_MARGIN) {
        const aboveTop = anchorRect.top - popH - POPOVER_GAP;
        if (aboveTop >= VIEWPORT_MARGIN) {
          top = aboveTop;
        } else {
          top = Math.max(VIEWPORT_MARGIN, vh - popH - VIEWPORT_MARGIN);
        }
      }

      setCoords({ left: Math.round(left), top: Math.round(top) });
    };

    computeCoords();
    window.addEventListener('resize', computeCoords);
    return () => {
      window.removeEventListener('resize', computeCoords);
    };
  }, [anchorRect]);

  useEffect(() => {
    if (!anchorRect) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (target.closest('[data-page-size-pill="true"]')) return;
      onClose();
    };

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('pointerdown', handlePointerDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, [anchorRect, onClose]);

  if (!anchorRect) return null;

  const fallbackLeft = Math.max(
    VIEWPORT_MARGIN,
    Math.min(
      (typeof window !== 'undefined' ? window.innerWidth : 1024) - 244 - VIEWPORT_MARGIN,
      anchorRect.left
    )
  );
  const fallbackTop = Math.max(VIEWPORT_MARGIN, anchorRect.bottom + POPOVER_GAP);

  return (
    <OverlayPortal id="page-size-pill-options-popover" open={Boolean(anchorRect)}>
      {({ zIndex, bringToFront }) => (
        <div
          ref={popoverRef}
          role="dialog"
          aria-label="Page size indicator options"
          onPointerDown={(e) => {
            e.stopPropagation();
            bringToFront();
          }}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            left: coords ? coords.left : Math.round(fallbackLeft),
            top: coords ? coords.top : Math.round(fallbackTop),
            zIndex,
          }}
          className="w-[244px] rounded-lg border border-slate-200/95 bg-white p-2.5 text-xs text-slate-700 shadow-lg select-none"
        >
          {/* Labels */}
          <div className="mb-2">
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Labels
            </div>
            <label className="flex items-center gap-2 rounded px-1 py-1 hover:bg-slate-50 cursor-pointer">
              <input
                type="checkbox"
                checked={prefs.showMeasurements}
                onChange={(e) =>
                  onChangePrefs({ showMeasurements: e.target.checked })
                }
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
              />
              <span className="text-slate-700">Show measurements</span>
            </label>
            <label className="flex items-center gap-2 rounded px-1 py-1 hover:bg-slate-50 cursor-pointer">
              <input
                type="checkbox"
                checked={prefs.showCommonNames}
                onChange={(e) =>
                  onChangePrefs({ showCommonNames: e.target.checked })
                }
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
              />
              <span className="text-slate-700">Show common names</span>
            </label>
          </div>

          <div className="my-2 border-t border-slate-100" />

          {/* Orientation */}
          <div className="mb-2">
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Orientation
            </div>
            <div className="flex flex-col">
              {ORIENTATION_OPTIONS.map((opt) => (
                <label
                  key={opt.value}
                  className="flex items-center gap-2 rounded px-1 py-1 hover:bg-slate-50 cursor-pointer"
                >
                  <input
                    type="radio"
                    name="page-size-orientation-mode"
                    value={opt.value}
                    checked={prefs.orientationMode === opt.value}
                    onChange={() => onChangePrefs({ orientationMode: opt.value })}
                    className="h-3.5 w-3.5 border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                  />
                  <span className="text-slate-700">{opt.label}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="my-2 border-t border-slate-100" />

          {/* Show on edges */}
          <div className="mb-2">
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Show on edges
            </div>
            <label className="flex items-center gap-2 rounded px-1 py-1 hover:bg-slate-50 cursor-pointer">
              <input
                type="checkbox"
                checked={prefs.showFirstAndLast}
                onChange={(e) =>
                  onChangePrefs({ showFirstAndLast: e.target.checked })
                }
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
              />
              <span className="text-slate-700">Also show above first page</span>
            </label>
          </div>

          <div className="my-2 border-t border-slate-100" />

          {/* Position */}
          <div>
            <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Position
            </div>
            <div
              role="radiogroup"
              aria-label="Page size indicator horizontal position"
              className="grid grid-cols-3 gap-0.5 rounded-md bg-slate-100 p-0.5"
            >
              {POSITION_OPTIONS.map((opt) => {
                const selected = prefs.position === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => onChangePrefs({ position: opt.value })}
                    className={`rounded px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                      selected
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </OverlayPortal>
  );
};
