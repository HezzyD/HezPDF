import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Hand, MousePointer, Type } from 'lucide-react';
import { ColumnSelectMode, TextSelectCopyFormat, ToolId } from '../types/pdf';
import { OverlayPortal } from '../utils/uiStacking';

export interface ModeToolStackProps {
  activeTool: ToolId;
  onSelectTool: (
    tool: ToolId,
    isMultiClick?: boolean,
    options?: { keepCurrentTab?: boolean }
  ) => void;
  columnSelectMode?: ColumnSelectMode;
  onSelectColumnMode?: (mode: ColumnSelectMode) => void;
  textSelectCopyFormat?: TextSelectCopyFormat;
  onChangeTextSelectCopyFormat?: (format: TextSelectCopyFormat) => void;
  textSelectIncludeTextAnnots?: boolean;
  onToggleTextSelectIncludeTextAnnots?: () => void;
  showNearTextAltHint?: boolean;
  onToggleShowNearTextAltHint?: () => void;
  /** Optional callback fired whenever the Text chevron dropdown opens or closes. */
  onSubmenuOpenChange?: (open: boolean) => void;
  /** Optional callback fired after the user picks a tool/mode (used by hover pop-downs to dismiss). */
  onToolAction?: () => void;
  /** Optional flag used to tailor tooltips in Read-Only mode. */
  isReadOnly?: boolean;
}

/**
 * Shared vertical 3-button Mode stack (Hand, Text split button + chevron menu, Annot)
 * rendered both in RibbonToolbar and in ReadOnlyToolPopdown.
 */
export const ModeToolStack: React.FC<ModeToolStackProps> = ({
  activeTool,
  onSelectTool,
  columnSelectMode = 'none',
  onSelectColumnMode,
  textSelectCopyFormat = 'plain',
  onChangeTextSelectCopyFormat,
  textSelectIncludeTextAnnots = false,
  onToggleTextSelectIncludeTextAnnots,
  showNearTextAltHint = true,
  onToggleShowNearTextAltHint,
  onSubmenuOpenChange,
  onToolAction,
  isReadOnly = false,
}) => {
  const [textColumnMenuOpen, setTextColumnMenuOpen] = useState(false);
  const [textColumnMenuPos, setTextColumnMenuPos] = useState<{ top: number; left: number }>({
    top: 0,
    left: 0,
  });
  const textColumnWrapRef = useRef<HTMLDivElement>(null);
  const textColumnMenuRef = useRef<HTMLDivElement>(null);
  const onSubmenuOpenChangeRef = useRef(onSubmenuOpenChange);
  onSubmenuOpenChangeRef.current = onSubmenuOpenChange;

  useEffect(() => {
    onSubmenuOpenChangeRef.current?.(textColumnMenuOpen);
  }, [textColumnMenuOpen]);

  useEffect(() => {
    return () => {
      onSubmenuOpenChangeRef.current?.(false);
    };
  }, []);

  useEffect(() => {
    if (!textColumnMenuOpen) return;

    const handleOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (
        !textColumnWrapRef.current?.contains(target) &&
        !textColumnMenuRef.current?.contains(target)
      ) {
        setTextColumnMenuOpen(false);
      }
    };

    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setTextColumnMenuOpen(false);
      }
    };

    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc, true);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc, true);
    };
  }, [textColumnMenuOpen]);

  return (
    <div className="flex flex-col justify-center gap-0.5">
      <button
        type="button"
        data-search-target="ribbon-hand"
        title="Hand Tool — Pan & scroll document"
        onClick={() => {
          setTextColumnMenuOpen(false);
          onSelectTool('hand');
          onToolAction?.();
        }}
        className={`relative flex items-center gap-1.5 px-2 h-[21px] rounded text-[11px] font-medium transition-colors select-none whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 ${
          activeTool === 'hand'
            ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-300/80'
            : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
        }`}
      >
        <span className="relative flex items-center justify-center w-3.5 h-3.5 shrink-0">
          <Hand className="w-3.5 h-3.5" />
        </span>
        <span>Hand</span>
      </button>

      <div ref={textColumnWrapRef} data-search-target="ribbon-text-select" className="relative flex items-center h-[21px] shrink-0">
        <button
          type="button"
          title={
            activeTool === 'text-select' && columnSelectMode === 'single'
              ? 'Area Select active — Drag a rectangle to extract text (Esc to return to standard Text Select)'
              : activeTool === 'text-select' && columnSelectMode === 'multi'
              ? 'Select Multiple Columns active — Drag across tables to auto-split or add columns (Esc to exit)'
              : 'Select Text — Drag over text to select, or drag blank space / hold Alt + drag for Area Select'
          }
          onClick={() => {
            setTextColumnMenuOpen(false);
            if (activeTool === 'text-select' && columnSelectMode !== 'none') {
              onSelectColumnMode?.('none');
            } else {
              onSelectTool('text-select');
            }
            onToolAction?.();
          }}
          className={`relative flex items-center gap-1.5 pl-2 pr-1.5 h-[21px] rounded-l text-[11px] font-medium transition-colors select-none whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 ${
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
          {activeTool === 'text-select' && columnSelectMode !== 'none' && (
            <span className="inline-flex items-center justify-center px-1 h-[13px] rounded bg-blue-600 text-white text-[9px] font-bold leading-none">
              {columnSelectMode === 'multi' ? 'M' : 'A'}
            </span>
          )}
        </button>
        <button
          type="button"
          aria-label="Text and area selection modes"
          title="Text Selection Mode, Copy Format & Options"
          onClick={(e) => {
            e.stopPropagation();
            if (!textColumnMenuOpen && textColumnWrapRef.current) {
              const rect = textColumnWrapRef.current.getBoundingClientRect();
              setTextColumnMenuPos({
                top: rect.bottom + 4,
                left: Math.max(8, Math.min(rect.left, window.innerWidth - 264)),
              });
            }
            setTextColumnMenuOpen((v) => !v);
          }}
          className={`flex items-center justify-center w-[15px] h-[21px] rounded-r border-l transition-colors select-none shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 ${
            textColumnMenuOpen
              ? 'bg-blue-600 text-white border-blue-500'
              : activeTool === 'text-select'
              ? columnSelectMode !== 'none'
                ? 'bg-blue-100/80 text-blue-700 border-blue-200 ring-1 ring-blue-400/90 hover:bg-blue-100'
                : 'bg-blue-100/60 text-blue-700 border-blue-200 ring-1 ring-blue-300/80 hover:bg-blue-100'
              : 'text-slate-500 border-slate-200/80 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <ChevronDown className="w-2.5 h-2.5" />
        </button>

        <OverlayPortal id="ribbon-text-column-menu" open={textColumnMenuOpen}>
          {({ zIndex, bringToFront }) => (
            <div
              ref={textColumnMenuRef}
              data-mode-tool-submenu="true"
              onPointerDownCapture={bringToFront}
              style={{ top: textColumnMenuPos.top, left: textColumnMenuPos.left, zIndex }}
              className="fixed w-[256px] bg-white border border-slate-200 rounded-md shadow-xl py-1 text-left text-xs text-slate-700 select-none"
            >
              {/* Section 1: MODE */}
              <div className="px-2.5 pt-1 pb-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-slate-400">
                Mode
              </div>
              <button
                type="button"
                onClick={() => {
                  onSelectColumnMode?.('none');
                  setTextColumnMenuOpen(false);
                  onToolAction?.();
                }}
                className={`w-full px-2.5 py-1.5 flex items-center gap-2 text-left transition-colors ${
                  activeTool === 'text-select' && columnSelectMode === 'none'
                    ? 'bg-blue-50 text-blue-700'
                    : 'hover:bg-slate-50 text-slate-700'
                }`}
              >
                <span className="flex items-center justify-center w-4 h-4 shrink-0 text-blue-600">
                  <Type className="w-3.5 h-3.5" />
                </span>
                <span className="flex-1 font-medium text-[11.5px] leading-tight">
                  Standard Text
                </span>
                {activeTool === 'text-select' && columnSelectMode === 'none' && (
                  <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  onSelectColumnMode?.('single');
                  setTextColumnMenuOpen(false);
                  onToolAction?.();
                }}
                className={`w-full px-2.5 py-1.5 flex items-center gap-2 text-left transition-colors ${
                  activeTool === 'text-select' && columnSelectMode === 'single'
                    ? 'bg-blue-50 text-blue-700'
                    : 'hover:bg-slate-50 text-slate-700'
                }`}
              >
                <span className="flex items-center justify-center w-4 h-4 shrink-0 text-blue-600">
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                    <rect
                      x="3.5"
                      y="2"
                      width="9"
                      height="12"
                      rx="1.2"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeDasharray="2.2 1.6"
                    />
                    <line x1="5.8" y1="5" x2="10.2" y2="5" stroke="currentColor" strokeWidth="1.2" />
                    <line x1="5.8" y1="8" x2="10.2" y2="8" stroke="currentColor" strokeWidth="1.2" />
                    <line x1="5.8" y1="11" x2="9.2" y2="11" stroke="currentColor" strokeWidth="1.2" />
                  </svg>
                </span>
                <span className="flex-1 font-medium text-[11.5px] leading-tight">
                  Area Select
                </span>
                {activeTool === 'text-select' && columnSelectMode === 'single' ? (
                  <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                ) : (
                  <span className="text-[10px] font-mono text-slate-400">Alt + Drag</span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  onSelectColumnMode?.('multi');
                  setTextColumnMenuOpen(false);
                  onToolAction?.();
                }}
                className={`w-full px-2.5 py-1.5 flex items-center gap-2 text-left transition-colors ${
                  activeTool === 'text-select' && columnSelectMode === 'multi'
                    ? 'bg-blue-50 text-blue-700'
                    : 'hover:bg-slate-50 text-slate-700'
                }`}
              >
                <span className="flex items-center justify-center w-4 h-4 shrink-0 text-blue-600">
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                    <rect
                      x="1.5"
                      y="2"
                      width="5.5"
                      height="12"
                      rx="1"
                      stroke="currentColor"
                      strokeWidth="1.35"
                      strokeDasharray="2 1.4"
                    />
                    <rect
                      x="9"
                      y="2"
                      width="5.5"
                      height="12"
                      rx="1"
                      stroke="currentColor"
                      strokeWidth="1.35"
                      strokeDasharray="2 1.4"
                    />
                    <line x1="3" y1="5.5" x2="5.5" y2="5.5" stroke="currentColor" strokeWidth="1.15" />
                    <line x1="3" y1="8.5" x2="5.5" y2="8.5" stroke="currentColor" strokeWidth="1.15" />
                    <line x1="10.5" y1="5.5" x2="13" y2="5.5" stroke="currentColor" strokeWidth="1.15" />
                    <line x1="10.5" y1="8.5" x2="13" y2="8.5" stroke="currentColor" strokeWidth="1.15" />
                  </svg>
                </span>
                <span className="flex-1 font-medium text-[11.5px] leading-tight">
                  Select Multiple Columns
                </span>
                {activeTool === 'text-select' && columnSelectMode === 'multi' && (
                  <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                )}
              </button>

              {/* Section 2: COPY FORMAT */}
              <div className="mt-1 pt-1 border-t border-slate-100">
                <div className="px-2.5 pt-0.5 pb-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-slate-400">
                  Copy Format
                </div>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={textSelectCopyFormat === 'plain'}
                  onClick={() => {
                    onChangeTextSelectCopyFormat?.('plain');
                    setTextColumnMenuOpen(false);
                  }}
                  className={`w-full px-2.5 py-1.5 flex items-center gap-2 text-left transition-colors ${
                    textSelectCopyFormat === 'plain'
                      ? 'bg-blue-50 text-blue-700'
                      : 'hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <span
                    className={`flex items-center justify-center w-3.5 h-3.5 rounded-full border shrink-0 transition-colors ${
                      textSelectCopyFormat === 'plain' ? 'border-blue-600' : 'border-slate-300'
                    }`}
                  >
                    {textSelectCopyFormat === 'plain' && (
                      <span className="w-2 h-2 rounded-full bg-blue-600" />
                    )}
                  </span>
                  <span className="flex-1 text-[11.5px] font-medium leading-tight">
                    Plain Text{' '}
                    <span className="text-[10px] font-normal text-slate-400">(Default)</span>
                  </span>
                  {textSelectCopyFormat === 'plain' && (
                    <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  )}
                </button>

                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={textSelectCopyFormat === 'rich'}
                  onClick={() => {
                    onChangeTextSelectCopyFormat?.('rich');
                    setTextColumnMenuOpen(false);
                  }}
                  className={`w-full px-2.5 py-1.5 flex items-center gap-2 text-left transition-colors ${
                    textSelectCopyFormat === 'rich'
                      ? 'bg-blue-50 text-blue-700'
                      : 'hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <span
                    className={`flex items-center justify-center w-3.5 h-3.5 rounded-full border shrink-0 transition-colors ${
                      textSelectCopyFormat === 'rich' ? 'border-blue-600' : 'border-slate-300'
                    }`}
                  >
                    {textSelectCopyFormat === 'rich' && (
                      <span className="w-2 h-2 rounded-full bg-blue-600" />
                    )}
                  </span>
                  <span className="flex-1 text-[11.5px] font-medium leading-tight">
                    Rich Text{' '}
                    <span className="text-[10px] font-normal text-slate-400">
                      (Bold, Italic, Color)
                    </span>
                  </span>
                  {textSelectCopyFormat === 'rich' && (
                    <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  )}
                </button>
              </div>

              {/* Section 3: OPTIONS */}
              <div className="mt-1 pt-1 border-t border-slate-100">
                <div className="px-2.5 pt-0.5 pb-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-slate-400">
                  Options
                </div>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={textSelectIncludeTextAnnots}
                  title="Applies to Standard Text & Area Select"
                  onClick={() => {
                    onToggleTextSelectIncludeTextAnnots?.();
                  }}
                  className="w-full px-2.5 py-1.5 flex items-start gap-2 text-left transition-colors hover:bg-slate-50 text-slate-700"
                >
                  <span
                    className={`mt-0.5 flex items-center justify-center w-3.5 h-3.5 rounded-[3px] border shrink-0 transition-colors ${
                      textSelectIncludeTextAnnots
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : 'bg-white border-slate-300 text-transparent'
                    }`}
                  >
                    <Check className="w-2.5 h-2.5 stroke-[3]" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[11.5px] font-medium leading-tight text-slate-700">
                      Include Typewriter &amp; Textbox
                    </div>
                    <div className="mt-0.5 text-[10px] leading-snug text-slate-400">
                      Applies to Standard Text &amp; Area Select
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={showNearTextAltHint}
                  title='Show floating "Hold Alt for Area Select" hint when hovering near text'
                  onClick={() => {
                    onToggleShowNearTextAltHint?.();
                  }}
                  className="w-full px-2.5 py-1.5 flex items-start gap-2 text-left transition-colors hover:bg-slate-50 text-slate-700"
                >
                  <span
                    className={`mt-0.5 flex items-center justify-center w-3.5 h-3.5 rounded-[3px] border shrink-0 transition-colors ${
                      showNearTextAltHint
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : 'bg-white border-slate-300 text-transparent'
                    }`}
                  >
                    <Check className="w-2.5 h-2.5 stroke-[3]" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[11.5px] font-medium leading-tight text-slate-700">
                      Show &ldquo;Hold Alt for Area Select&rdquo; hint
                    </div>
                  </div>
                </button>
              </div>
            </div>
          )}
        </OverlayPortal>
      </div>

      <button
        type="button"
        data-search-target="ribbon-annot-select"
        title={
          isReadOnly
            ? 'Annotation Selection (Read-Only) — Inspect or copy existing markups'
            : 'Annotation Selection — Click or drag marquee box to select & move markups'
        }
        onClick={() => {
          setTextColumnMenuOpen(false);
          onSelectTool('annot-select');
          onToolAction?.();
        }}
        className={`relative flex items-center gap-1.5 px-2 h-[21px] rounded text-[11px] font-medium transition-colors select-none whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-600 ${
          activeTool === 'annot-select'
            ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-300/80'
            : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
        }`}
      >
        <span className="relative flex items-center justify-center w-3.5 h-3.5 shrink-0">
          <MousePointer className="w-3.5 h-3.5" />
        </span>
        <span>Annot</span>
      </button>
    </div>
  );
};
