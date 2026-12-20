import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Highlighter, Keyboard, PanelTop, PanelTopClose, Pin, Unlock } from 'lucide-react';
import { ColumnSelectMode, TextSelectCopyFormat, ToolId } from '../types/pdf';
import { OverlayPortal } from '../utils/uiStacking';
import { ModeToolStack } from './ModeToolStack';

export interface ReadOnlyToolPopdownProps {
  isReadOnly: boolean;
  isReadingMode?: boolean;
  isReadingHeaderRevealed?: boolean;
  hasActiveDoc: boolean;
  /** Suppress pop-down while the full ribbon or Reading Mode selection overlay ribbon is shown. */
  suppressed?: boolean;
  activeTool: ToolId;
  columnSelectMode?: ColumnSelectMode;
  onSelectTool: (
    tool: ToolId,
    isMultiClick?: boolean,
    options?: { keepCurrentTab?: boolean }
  ) => void;
  onSelectColumnMode?: (mode: ColumnSelectMode) => void;
  textSelectCopyFormat?: TextSelectCopyFormat;
  onChangeTextSelectCopyFormat?: (format: TextSelectCopyFormat) => void;
  textSelectIncludeTextAnnots?: boolean;
  onToggleTextSelectIncludeTextAnnots?: () => void;
  showNearTextAltHint?: boolean;
  onToggleShowNearTextAltHint?: () => void;
  showRibbonInReadOnly?: boolean;
  onToggleShowRibbonInReadOnly?: () => void;
  onRequestTurnOffReadOnly?: () => void;
  activeHighlightColor?: string;
  onSelectHighlightColor?: (color: string) => void;
  onExitReadingMode?: () => void;
  quickAccessRef: React.RefObject<HTMLDivElement | null>;
  viewportRef: React.RefObject<HTMLDivElement | null>;
}

const TRIGGER_ZONE_WIDTH_PX = 240;
const TRIGGER_ZONE_HEIGHT_PX = 28;
const DISMISS_BUFFER_PX = 28;
const READING_HEADER_HEIGHT_PX = 36;

const QUICK_HIGHLIGHT_SWATCHES = [
  { hex: '#FFF300', label: 'Yellow' },
  { hex: '#76FF7A', label: 'Green' },
  { hex: '#70D6FF', label: 'Blue' },
  { hex: '#FF85C8', label: 'Pink' },
] as const;

interface SimpleRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function isPointInRect(x: number, y: number, r: SimpleRect): boolean {
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

function distancePointToRect(x: number, y: number, r: SimpleRect): number {
  const dx = Math.max(r.left - x, 0, x - r.right);
  const dy = Math.max(r.top - y, 0, y - r.bottom);
  return Math.hypot(dx, dy);
}

/**
 * Compact top-left floating tool pop-down shown on hover in Read-Only mode or
 * Reading Mode when the main RibbonToolbar is hidden. Renders the shared
 * ModeToolStack (Hand / Text / Annot) plus mode-appropriate quick tools and actions.
 */
export function ReadOnlyToolPopdown({
  isReadOnly,
  isReadingMode = false,
  hasActiveDoc,
  suppressed = false,
  activeTool,
  columnSelectMode = 'none',
  onSelectTool,
  onSelectColumnMode,
  textSelectCopyFormat = 'plain',
  onChangeTextSelectCopyFormat,
  textSelectIncludeTextAnnots = false,
  onToggleTextSelectIncludeTextAnnots,
  showNearTextAltHint = true,
  onToggleShowNearTextAltHint,
  showRibbonInReadOnly = false,
  onToggleShowRibbonInReadOnly,
  onRequestTurnOffReadOnly,
  activeHighlightColor = '#FFF300',
  onSelectHighlightColor,
  onExitReadingMode,
  quickAccessRef,
  viewportRef,
}: ReadOnlyToolPopdownProps) {
  const [open, setOpen] = useState(false);
  const [anchorPos, setAnchorPos] = useState<{ left: number; top: number }>({ left: 8, top: 40 });
  const popdownRef = useRef<HTMLDivElement | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const submenuOpenRef = useRef(false);

  const active = (isReadOnly || isReadingMode) && hasActiveDoc && !suppressed;

  const handleSubmenuOpenChange = useCallback((isOpen: boolean) => {
    submenuOpenRef.current = isOpen;
  }, []);

  const getStableHeaderHeight = useCallback((): number => {
    const qaEl = quickAccessRef.current;
    const headerEl = qaEl?.closest('header') as HTMLElement | null;
    if (headerEl && headerEl.offsetHeight > 0) {
      return headerEl.offsetHeight;
    }
    const rawQuickRect = qaEl ? qaEl.getBoundingClientRect() : null;
    if (rawQuickRect && rawQuickRect.height > 0) {
      return rawQuickRect.height;
    }
    return READING_HEADER_HEIGHT_PX;
  }, [quickAccessRef]);

  const computeAnchorPos = useCallback((): { left: number; top: number } => {
    const qaEl = quickAccessRef.current;
    const vpEl = viewportRef.current;
    const rawQuickRect = qaEl ? qaEl.getBoundingClientRect() : null;
    const vpRect = vpEl ? vpEl.getBoundingClientRect() : null;

    if (isReadingMode) {
      // Lock anchorPos directly below the tab strip height so the popdown never shifts
      // vertically when the auto-hide tab strip appears or disappears.
      const headerHeight = getStableHeaderHeight();
      const left = Math.max(
        6,
        Math.round(
          rawQuickRect && rawQuickRect.width > 0 ? rawQuickRect.left : (vpRect?.left ?? 0) + 8
        )
      );
      return { left, top: Math.round(headerHeight + 4) };
    }

    const isQuickOnScreen = Boolean(
      rawQuickRect && rawQuickRect.width > 0 && rawQuickRect.height > 0 && rawQuickRect.bottom > 4
    );
    if (isQuickOnScreen && rawQuickRect) {
      return {
        left: Math.max(6, Math.round(rawQuickRect.left)),
        top: Math.round(rawQuickRect.bottom + 4),
      };
    }
    return {
      left: Math.max(8, Math.round((vpRect?.left ?? 0) + 8)),
      top: Math.round(READING_HEADER_HEIGHT_PX + 4),
    };
  }, [isReadingMode, getStableHeaderHeight, quickAccessRef, viewportRef]);

  // Close immediately if neither Read-Only nor Reading Mode is active, ribbon is shown, or active doc clears
  useEffect(() => {
    if (!active) {
      submenuOpenRef.current = false;
      setOpen(false);
    }
  }, [active]);

  // Pointer tracking for trigger zone entry and 28px dismiss buffer
  useEffect(() => {
    if (!active) return;

    const getTriggerRects = (): {
      quickRect: SimpleRect | null;
      edgeRect: SimpleRect | null;
    } => {
      const qaEl = quickAccessRef.current;
      const vpEl = viewportRef.current;
      const rawQuickRect = qaEl ? qaEl.getBoundingClientRect() : null;

      if (isReadingMode) {
        const headerHeight = getStableHeaderHeight();
        const vp = vpEl ? vpEl.getBoundingClientRect() : null;
        const zoneLeft = Math.min(
          0,
          rawQuickRect && rawQuickRect.width > 0 ? rawQuickRect.left : vp?.left ?? 0
        );
        const zoneRight = Math.max(
          zoneLeft + TRIGGER_ZONE_WIDTH_PX,
          rawQuickRect && rawQuickRect.width > 0 ? rawQuickRect.right : 0
        );
        const edgeRect: SimpleRect = {
          left: zoneLeft,
          top: 0,
          right: zoneRight,
          bottom: Math.round(headerHeight + TRIGGER_ZONE_HEIGHT_PX),
        };
        return { quickRect: null, edgeRect };
      }

      const isQuickVisible = Boolean(
        rawQuickRect && rawQuickRect.width > 0 && rawQuickRect.height > 0 && rawQuickRect.bottom > 4
      );
      const quickRect = isQuickVisible ? rawQuickRect : null;

      let edgeRect: SimpleRect | null = null;
      if (vpEl) {
        const vp = vpEl.getBoundingClientRect();
        const edgeLeft = quickRect ? Math.min(quickRect.left, vp.left) : vp.left;
        edgeRect = {
          left: edgeLeft,
          top: vp.top,
          right: edgeLeft + TRIGGER_ZONE_WIDTH_PX,
          bottom: vp.top + TRIGGER_ZONE_HEIGHT_PX,
        };
      } else if (quickRect) {
        edgeRect = {
          left: quickRect.left,
          top: quickRect.bottom,
          right: quickRect.left + TRIGGER_ZONE_WIDTH_PX,
          bottom: quickRect.bottom + TRIGGER_ZONE_HEIGHT_PX,
        };
      }
      return { quickRect, edgeRect };
    };

    const handlePointerMove = (e: PointerEvent) => {
      // Avoid opening while dragging/panning/selecting with a button held
      if (!openRef.current && e.buttons !== 0) return;

      const x = e.clientX;
      const y = e.clientY;
      const { quickRect, edgeRect } = getTriggerRects();

      const inQuick = quickRect ? isPointInRect(x, y, quickRect) : false;
      const inEdge = edgeRect ? isPointInRect(x, y, edgeRect) : false;

      if (!openRef.current) {
        if (inQuick || inEdge) {
          setAnchorPos(computeAnchorPos());
          setOpen(true);
        }
        return;
      }

      // Pause 28px hover-leave auto-dismiss while the Text chevron dropdown is open
      if (submenuOpenRef.current) return;

      // Already open: keep visible while within DISMISS_BUFFER_PX of pop-down OR trigger zone
      let minDist = Infinity;
      const popEl = popdownRef.current;
      if (popEl) {
        minDist = Math.min(minDist, distancePointToRect(x, y, popEl.getBoundingClientRect()));
      }
      if (quickRect) {
        minDist = Math.min(minDist, distancePointToRect(x, y, quickRect));
      }
      if (edgeRect) {
        minDist = Math.min(minDist, distancePointToRect(x, y, edgeRect));
      }

      if (minDist > DISMISS_BUFFER_PX) {
        setOpen(false);
      }
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (!openRef.current) return;
      const target = e.target as HTMLElement | null;
      if (target && popdownRef.current?.contains(target)) return;
      if (target && quickAccessRef.current?.contains(target)) return;
      if (target?.closest?.('[data-mode-tool-submenu="true"]')) return;
      setOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!openRef.current) return;
      if (e.key === 'Escape') {
        if (submenuOpenRef.current) return;
        setOpen(false);
      }
    };

    const handleWindowBlur = () => {
      if (openRef.current && !submenuOpenRef.current) {
        setOpen(false);
      }
    };

    const handleMouseLeaveDoc = () => {
      if (openRef.current && !submenuOpenRef.current) {
        setOpen(false);
      }
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('blur', handleWindowBlur);
    document.documentElement.addEventListener('mouseleave', handleMouseLeaveDoc);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('blur', handleWindowBlur);
      document.documentElement.removeEventListener('mouseleave', handleMouseLeaveDoc);
    };
  }, [active, isReadingMode, quickAccessRef, viewportRef, getStableHeaderHeight, computeAnchorPos]);

  const normalizedActiveHighlightHex = activeHighlightColor.trim().toUpperCase();
  const showReadingEditTools = isReadingMode && !isReadOnly;

  return (
    <OverlayPortal id="readonly-tool-popdown" open={open && active}>
      {({ zIndex }) => (
        <div
          ref={popdownRef}
          role="toolbar"
          aria-label={isReadOnly ? 'Read-Only Tool Switcher' : 'Quick Tool Switcher'}
          style={{
            position: 'fixed',
            left: anchorPos.left,
            top: anchorPos.top,
            zIndex,
          }}
          className="bg-white/95 backdrop-blur-sm border border-slate-200/95 rounded-md shadow-lg px-1.5 py-1.5 select-none animate-in fade-in duration-100"
        >
          <ModeToolStack
            activeTool={activeTool}
            onSelectTool={onSelectTool}
            columnSelectMode={columnSelectMode}
            onSelectColumnMode={onSelectColumnMode}
            textSelectCopyFormat={textSelectCopyFormat}
            onChangeTextSelectCopyFormat={onChangeTextSelectCopyFormat}
            textSelectIncludeTextAnnots={textSelectIncludeTextAnnots}
            onToggleTextSelectIncludeTextAnnots={onToggleTextSelectIncludeTextAnnots}
            showNearTextAltHint={showNearTextAltHint}
            onToggleShowNearTextAltHint={onToggleShowNearTextAltHint}
            onSubmenuOpenChange={handleSubmenuOpenChange}
            onToolAction={() => setOpen(false)}
            isReadOnly={isReadOnly}
          />

          {showReadingEditTools && (
            <div className="mt-1.5 pt-1.5 border-t border-slate-200/80 flex flex-col gap-1">
              <button
                type="button"
                title="Text Highlight — Drag across text to highlight"
                onClick={() => {
                  setOpen(false);
                  onSelectTool('highlight', false, { keepCurrentTab: true });
                }}
                className={`flex items-center gap-1.5 px-2 h-[21px] rounded text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 ${
                  activeTool === 'highlight'
                    ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-300/80'
                    : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
                }`}
              >
                <span className="relative flex items-center justify-center w-3.5 h-3.5 shrink-0">
                  <Highlighter className="w-3.5 h-3.5" />
                  <span
                    aria-hidden="true"
                    style={{ backgroundColor: activeHighlightColor }}
                    className="absolute -bottom-0.5 inset-x-0 h-[2px] rounded-full"
                  />
                </span>
                <span>Highlight</span>
              </button>

              <div
                className="flex items-center justify-between gap-1.5 px-2 py-0.5"
                role="group"
                aria-label="Quick highlight colors"
              >
                {QUICK_HIGHLIGHT_SWATCHES.map((swatch) => {
                  const isSelected = normalizedActiveHighlightHex === swatch.hex.toUpperCase();
                  return (
                    <button
                      key={swatch.hex}
                      type="button"
                      title={`Highlight (${swatch.label})`}
                      aria-label={`Highlight ${swatch.label}`}
                      aria-pressed={isSelected}
                      onClick={() => {
                        onSelectHighlightColor?.(swatch.hex);
                        setOpen(false);
                      }}
                      style={{ backgroundColor: swatch.hex }}
                      className={`w-3.5 h-3.5 rounded-full border border-slate-400/70 transition-transform hover:scale-110 cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-600 ${
                        isSelected ? 'ring-2 ring-blue-600 ring-offset-1' : ''
                      }`}
                    />
                  );
                })}
              </div>

              <button
                type="button"
                title="Typewriter — Click anywhere on the page to type a note"
                onClick={() => {
                  setOpen(false);
                  onSelectTool('typewriter', false, { keepCurrentTab: true });
                }}
                className={`flex items-center gap-1.5 px-2 h-[21px] rounded text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 ${
                  activeTool === 'typewriter'
                    ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-300/80'
                    : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
                }`}
              >
                <span className="flex items-center justify-center w-3.5 h-3.5 shrink-0">
                  <Keyboard className="w-3.5 h-3.5" />
                </span>
                <span>Typewriter</span>
              </button>
            </div>
          )}

          <div className="mt-1.5 pt-1.5 border-t border-slate-200/80 flex flex-col gap-0.5">
            {isReadOnly && (
              <>
                <button
                  type="button"
                  title="Turn off Read-Only mode for this tab"
                  onClick={() => {
                    setOpen(false);
                    onRequestTurnOffReadOnly?.();
                  }}
                  className="flex items-center gap-1.5 px-2 h-[21px] rounded text-[11px] font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-950 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600"
                >
                  <span className="flex items-center justify-center w-3.5 h-3.5 shrink-0 text-slate-500">
                    <Unlock className="w-3.5 h-3.5" />
                  </span>
                  <span>Turn off Read-Only</span>
                </button>
                <button
                  type="button"
                  title={
                    showRibbonInReadOnly
                      ? 'Hide the toolbar ribbon and return to full viewport'
                      : 'Show the toolbar ribbon in Read-Only mode (editing controls stay locked)'
                  }
                  onClick={() => {
                    setOpen(false);
                    onToggleShowRibbonInReadOnly?.();
                  }}
                  className="flex items-center gap-1.5 px-2 h-[21px] rounded text-[11px] font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-950 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600"
                >
                  <span className="flex items-center justify-center w-3.5 h-3.5 shrink-0 text-slate-500">
                    {showRibbonInReadOnly ? (
                      <PanelTopClose className="w-3.5 h-3.5" />
                    ) : (
                      <PanelTop className="w-3.5 h-3.5" />
                    )}
                  </span>
                  <span>{showRibbonInReadOnly ? 'Hide ribbon' : 'Show ribbon'}</span>
                </button>
              </>
            )}

            {isReadingMode && (
              <button
                type="button"
                title="Pin ribbon and tab strip"
                onClick={() => {
                  setOpen(false);
                  onExitReadingMode?.();
                }}
                className="flex items-center gap-1.5 px-2 h-[21px] rounded text-[11px] font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-950 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600"
              >
                <span className="flex items-center justify-center w-3.5 h-3.5 shrink-0 text-slate-500">
                  <Pin className="w-3.5 h-3.5" />
                </span>
                <span>Pin ribbon</span>
              </button>
            )}
          </div>
        </div>
      )}
    </OverlayPortal>
  );
}
