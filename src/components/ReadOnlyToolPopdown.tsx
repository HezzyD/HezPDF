import React, { useEffect, useRef, useState } from 'react';
import { Hand, MousePointer, Type } from 'lucide-react';
import { ToolId } from '../types/pdf';
import { OverlayPortal } from '../utils/uiStacking';

export interface ReadOnlyToolPopdownProps {
  isReadOnly: boolean;
  hasActiveDoc: boolean;
  activeTool: ToolId;
  columnSelectMode?: 'none' | 'single' | 'multi';
  onSelectTool: (tool: ToolId) => void;
  onSelectColumnMode?: (mode: 'none' | 'single' | 'multi') => void;
  quickAccessRef: React.RefObject<HTMLDivElement | null>;
  viewportRef: React.RefObject<HTMLDivElement | null>;
}

const TRIGGER_ZONE_WIDTH_PX = 240;
const TRIGGER_ZONE_HEIGHT_PX = 28;
const DISMISS_BUFFER_PX = 28;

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
 * Compact top-left floating 3-button vertical tool stack (Hand / Text / Annot)
 * shown on hover in Read-Only mode when the main RibbonToolbar is hidden.
 *
 * Trigger zone:
 * - Top-left Save-through-Print header buttons (`quickAccessRef`), OR
 * - A 240px × 28px invisible hover strip along the top-left edge of the PDF viewport
 *   directly beneath the Save–Print header area.
 *
 * Dismisses when pointer moves > 28px outside both the pop-down and the trigger zone,
 * on Escape, on tool selection, or on outside click.
 */
export function ReadOnlyToolPopdown({
  isReadOnly,
  hasActiveDoc,
  activeTool,
  columnSelectMode = 'none',
  onSelectTool,
  onSelectColumnMode,
  quickAccessRef,
  viewportRef,
}: ReadOnlyToolPopdownProps) {
  const [open, setOpen] = useState(false);
  const [anchorPos, setAnchorPos] = useState<{ left: number; top: number }>({ left: 8, top: 40 });
  const popdownRef = useRef<HTMLDivElement | null>(null);
  const openRef = useRef(open);
  openRef.current = open;

  // Close immediately if Read-Only mode turns off or active document clears
  useEffect(() => {
    if (!isReadOnly || !hasActiveDoc) {
      setOpen(false);
    }
  }, [isReadOnly, hasActiveDoc]);

  // Pointer tracking for trigger zone entry and 28px dismiss buffer
  useEffect(() => {
    if (!isReadOnly || !hasActiveDoc) return;

    const getTriggerRects = (): {
      quickRect: SimpleRect | null;
      edgeRect: SimpleRect | null;
    } => {
      const qaEl = quickAccessRef.current;
      const vpEl = viewportRef.current;
      const quickRect = qaEl ? qaEl.getBoundingClientRect() : null;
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
          const left = Math.max(6, Math.round(quickRect?.left ?? edgeRect?.left ?? 8));
          const top = Math.round((quickRect?.bottom ?? edgeRect?.top ?? 36) + 4);
          setAnchorPos({ left, top });
          setOpen(true);
        }
        return;
      }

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
      const target = e.target as Node | null;
      if (target && popdownRef.current?.contains(target)) return;
      if (target && quickAccessRef.current?.contains(target)) return;
      setOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!openRef.current) return;
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };

    const handleWindowBlur = () => {
      if (openRef.current) {
        setOpen(false);
      }
    };

    const handleMouseLeaveDoc = () => {
      if (openRef.current) {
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
  }, [isReadOnly, hasActiveDoc, quickAccessRef, viewportRef]);

  const handleChooseTool = (tool: ToolId) => {
    if (tool === 'text-select' && activeTool === 'text-select' && columnSelectMode !== 'none') {
      onSelectColumnMode?.('none');
    } else {
      onSelectTool(tool);
    }
    setOpen(false);
  };

  return (
    <OverlayPortal id="readonly-tool-popdown" open={open && isReadOnly && hasActiveDoc}>
      {({ zIndex }) => (
        <div
          ref={popdownRef}
          role="toolbar"
          aria-label="Read-Only Tool Switcher"
          style={{
            position: 'fixed',
            left: anchorPos.left,
            top: anchorPos.top,
            zIndex,
          }}
          className="bg-white/95 backdrop-blur-sm border border-slate-200/95 rounded-md shadow-lg px-1.5 py-1.5 select-none animate-in fade-in duration-100"
        >
          <div className="flex flex-col justify-center gap-0.5 min-w-[74px]">
            <button
              type="button"
              title="Hand Tool — Pan & scroll document"
              onClick={() => handleChooseTool('hand')}
              className={`relative flex items-center gap-1.5 px-2 h-[21px] rounded text-[11px] font-medium transition-colors select-none whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 ${
                activeTool === 'hand'
                  ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-300/80'
                  : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
              }`}
            >
              <span className="flex items-center justify-center w-3.5 h-3.5 shrink-0">
                <Hand className="w-3.5 h-3.5" />
              </span>
              <span>Hand</span>
            </button>

            <button
              type="button"
              title="Select Text — Drag over text to select and copy"
              onClick={() => handleChooseTool('text-select')}
              className={`relative flex items-center gap-1.5 px-2 h-[21px] rounded text-[11px] font-medium transition-colors select-none whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 ${
                activeTool === 'text-select'
                  ? columnSelectMode !== 'none'
                    ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-400/90'
                    : 'bg-blue-50 text-blue-700 ring-1 ring-blue-300/80'
                  : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
              }`}
            >
              <span className="flex items-center justify-center w-3.5 h-3.5 shrink-0">
                <Type className="w-3.5 h-3.5" />
              </span>
              <span>Text</span>
            </button>

            <button
              type="button"
              title="Annotation Selection (Read-Only) — Inspect or copy existing markups"
              onClick={() => handleChooseTool('annot-select')}
              className={`relative flex items-center gap-1.5 px-2 h-[21px] rounded text-[11px] font-medium transition-colors select-none whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 ${
                activeTool === 'annot-select'
                  ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-300/80'
                  : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
              }`}
            >
              <span className="flex items-center justify-center w-3.5 h-3.5 shrink-0">
                <MousePointer className="w-3.5 h-3.5" />
              </span>
              <span>Annot</span>
            </button>
          </div>
          <div className="mt-1 pt-0.5 border-t border-slate-100 text-[9px] font-semibold text-slate-400 uppercase tracking-wider text-center leading-tight">
            Mode
          </div>
        </div>
      )}
    </OverlayPortal>
  );
}
