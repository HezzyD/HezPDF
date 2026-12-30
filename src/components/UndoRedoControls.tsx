import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Redo2, Undo2 } from 'lucide-react';
import { PdfAnnotation, UndoHistoryEntry } from '../types/pdf';
import { OverlayPortal } from '../utils/uiStacking';
import { buildRedoHistoryItems, buildUndoHistoryItems } from '../utils/undoHistory';

interface UndoRedoControlsProps {
  undoStack: UndoHistoryEntry[];
  redoStack: UndoHistoryEntry[];
  currentAnnotations: PdfAnnotation[];
  disabled?: boolean;
  onUndoSteps: (steps: number) => void;
  onRedoSteps: (steps: number) => void;
}

export const UndoRedoControls: React.FC<UndoRedoControlsProps> = ({
  undoStack,
  redoStack,
  currentAnnotations,
  disabled = false,
  onUndoSteps,
  onRedoSteps,
}) => {
  const [openMenu, setOpenMenu] = useState<'undo' | 'redo' | null>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [hoveredCount, setHoveredCount] = useState<number | null>(null);

  const undoWrapRef = useRef<HTMLDivElement | null>(null);
  const redoWrapRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const canUndo = undoStack.length > 0 && !disabled;
  const canRedo = redoStack.length > 0 && !disabled;

  const undoItems = useMemo(
    () => (openMenu === 'undo' ? buildUndoHistoryItems(undoStack, currentAnnotations) : []),
    [openMenu, undoStack, currentAnnotations]
  );

  const redoItems = useMemo(
    () => (openMenu === 'redo' ? buildRedoHistoryItems(redoStack, currentAnnotations) : []),
    [openMenu, redoStack, currentAnnotations]
  );

  useEffect(() => {
    if (openMenu === 'undo' && !canUndo) setOpenMenu(null);
    if (openMenu === 'redo' && !canRedo) setOpenMenu(null);
  }, [openMenu, canUndo, canRedo]);

  useEffect(() => {
    if (!openMenu) {
      setHoveredCount(null);
      return;
    }

    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (
        menuRef.current?.contains(target) ||
        undoWrapRef.current?.contains(target) ||
        redoWrapRef.current?.contains(target)
      ) {
        return;
      }
      setOpenMenu(null);
    };

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenu(null);
      }
    };

    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [openMenu]);

  const computeMenuPosition = (anchorEl: HTMLElement | null) => {
    if (!anchorEl) return { top: 44, left: 8 };
    const rect = anchorEl.getBoundingClientRect();
    const widthEst = 244;
    return {
      top: rect.bottom + 4,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - widthEst - 8)),
    };
  };

  const toggleMenu = (kind: 'undo' | 'redo') => {
    if (kind === 'undo' && !canUndo) return;
    if (kind === 'redo' && !canRedo) return;
    if (openMenu === kind) {
      setOpenMenu(null);
      return;
    }
    const anchorEl = kind === 'undo' ? undoWrapRef.current : redoWrapRef.current;
    setMenuPos(computeMenuPosition(anchorEl));
    setHoveredCount(1);
    setOpenMenu(kind);
  };

  const activeItems = openMenu === 'undo' ? undoItems : redoItems;
  const activeVerb = openMenu === 'undo' ? 'Undo' : 'Redo';
  const highlightedCount = hoveredCount ?? 1;

  return (
    <div className="flex items-center gap-0.5 shrink-0">
      {/* Undo Split Button */}
      <div
        ref={undoWrapRef}
        className={`inline-flex items-center rounded border transition-colors ${
          openMenu === 'undo'
            ? 'bg-slate-800 border-slate-600'
            : canUndo
            ? 'border-transparent hover:border-slate-700/80 hover:bg-slate-800/70'
            : 'border-transparent opacity-35'
        }`}
      >
        <button
          type="button"
          disabled={!canUndo}
          onClick={() => {
            setOpenMenu(null);
            onUndoSteps(1);
          }}
          title="Undo (Ctrl+Z)"
          aria-label="Undo"
          className="flex items-center justify-center w-6 h-6 text-slate-200 hover:text-white hover:bg-slate-700/80 rounded-l transition-colors disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:text-slate-400"
        >
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={!canUndo}
          onClick={() => toggleMenu('undo')}
          title="Undo history"
          aria-label="Undo history"
          aria-haspopup="menu"
          aria-expanded={openMenu === 'undo'}
          className={`flex items-center justify-center w-3.5 h-6 text-slate-300 hover:text-white hover:bg-slate-700/80 rounded-r border-l transition-colors disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:text-slate-500 ${
            canUndo ? 'border-slate-700/60' : 'border-transparent'
          }`}
        >
          <ChevronDown className="w-2.5 h-2.5" />
        </button>
      </div>

      {/* Redo Split Button */}
      <div
        ref={redoWrapRef}
        className={`inline-flex items-center rounded border transition-colors ${
          openMenu === 'redo'
            ? 'bg-slate-800 border-slate-600'
            : canRedo
            ? 'border-transparent hover:border-slate-700/80 hover:bg-slate-800/70'
            : 'border-transparent opacity-35'
        }`}
      >
        <button
          type="button"
          disabled={!canRedo}
          onClick={() => {
            setOpenMenu(null);
            onRedoSteps(1);
          }}
          title="Redo (Ctrl+Y)"
          aria-label="Redo"
          className="flex items-center justify-center w-6 h-6 text-slate-200 hover:text-white hover:bg-slate-700/80 rounded-l transition-colors disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:text-slate-400"
        >
          <Redo2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={!canRedo}
          onClick={() => toggleMenu('redo')}
          title="Redo history"
          aria-label="Redo history"
          aria-haspopup="menu"
          aria-expanded={openMenu === 'redo'}
          className={`flex items-center justify-center w-3.5 h-6 text-slate-300 hover:text-white hover:bg-slate-700/80 rounded-r border-l transition-colors disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:text-slate-500 ${
            canRedo ? 'border-slate-700/60' : 'border-transparent'
          }`}
        >
          <ChevronDown className="w-2.5 h-2.5" />
        </button>
      </div>

      {/* MS Word-Style Cumulative History Dropdown */}
      <OverlayPortal id="undo-redo-history-menu" open={Boolean(openMenu && activeItems.length > 0)}>
        {({ zIndex, bringToFront }) => (
          <div
            ref={menuRef}
            role="menu"
            aria-label={`${activeVerb} history`}
            onMouseDown={bringToFront}
            style={{
              position: 'fixed',
              top: menuPos.top,
              left: menuPos.left,
              zIndex,
            }}
            className="w-[244px] bg-white border border-slate-200 rounded-md shadow-xl text-slate-800 overflow-hidden select-none"
          >
            <div
              className="max-h-60 overflow-y-auto py-1"
              onMouseLeave={() => setHoveredCount(1)}
            >
              {activeItems.map((item) => {
                const isSelectedRange = item.steps <= highlightedCount;
                const isRangeTip = item.steps === highlightedCount;
                return (
                  <button
                    key={item.steps}
                    type="button"
                    role="menuitem"
                    title={item.label}
                    onMouseEnter={() => setHoveredCount(item.steps)}
                    onClick={() => {
                      const targetKind = openMenu;
                      setOpenMenu(null);
                      if (targetKind === 'undo') {
                        onUndoSteps(item.steps);
                      } else if (targetKind === 'redo') {
                        onRedoSteps(item.steps);
                      }
                    }}
                    className={`w-full text-left px-2.5 py-1 text-xs flex items-center gap-2 transition-colors ${
                      isRangeTip
                        ? 'bg-blue-100 text-blue-900 font-medium'
                        : isSelectedRange
                        ? 'bg-blue-50 text-blue-800'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span className="w-4 text-[10px] tabular-nums text-slate-400 shrink-0 text-right">
                      {item.steps}.
                    </span>
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
            <div className="px-2.5 py-1.5 bg-slate-50 border-t border-slate-200 text-[11px] font-medium text-slate-600 text-center">
              {activeVerb} {highlightedCount} {highlightedCount === 1 ? 'action' : 'actions'}
            </div>
          </div>
        )}
      </OverlayPortal>
    </div>
  );
};
