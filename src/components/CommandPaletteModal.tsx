import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, CornerDownLeft, FileSearch, Search, X } from 'lucide-react';
import {
  type CommandCategory,
  type CommandItem,
  searchCommands,
} from '../utils/commandSearch';
import { OVERLAY_TIER_Z } from '../utils/uiStacking';

interface CommandPaletteModalProps {
  open: boolean;
  items: CommandItem[];
  initialQuery?: string;
  recentCommandIds?: string[];
  hasActiveDoc: boolean;
  onExecuteCommand: (item: CommandItem) => void;
  onSearchInPdf?: (query: string) => void;
  onClose: () => void;
}

const CATEGORY_BADGE_CLASSES: Record<CommandCategory, string> = {
  Tool: 'bg-blue-50 text-blue-700 border-blue-200/90',
  Action: 'bg-emerald-50 text-emerald-700 border-emerald-200/90',
  Form: 'bg-indigo-50 text-indigo-700 border-indigo-200/90',
  View: 'bg-cyan-50 text-cyan-700 border-cyan-200/90',
  Setting: 'bg-amber-50 text-amber-800 border-amber-200/90',
};

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  open,
  items,
  initialQuery = '',
  recentCommandIds = [],
  hasActiveDoc,
  onExecuteCommand,
  onSearchInPdf,
  onClose,
}) => {
  const [query, setQuery] = useState(initialQuery);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) return;
    setQuery(initialQuery);
    setActiveIndex(0);
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, [open, initialQuery]);

  const trimmedQuery = query.trim();

  const results = useMemo(
    () =>
      searchCommands(items, query, {
        limit: trimmedQuery ? 18 : 12,
        recentIds: recentCommandIds,
      }),
    [items, query, trimmedQuery, recentCommandIds]
  );

  const showPdfCrossLink = Boolean(trimmedQuery.length > 0 && hasActiveDoc && onSearchInPdf);
  const totalSelectableRows = results.length + (showPdfCrossLink ? 1 : 0);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const el = itemRefs.current[activeIndex];
    if (el) {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, open]);

  useEffect(() => {
    if (!open) return;
    const handleGlobalKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleGlobalKey, true);
    return () => window.removeEventListener('keydown', handleGlobalKey, true);
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  const triggerRowAt = (idx: number) => {
    if (idx < results.length) {
      const cmd = results[idx];
      if (!cmd) return;
      onExecuteCommand(cmd);
      onClose();
      return;
    }
    if (showPdfCrossLink && onSearchInPdf) {
      onClose();
      onSearchInPdf(trimmedQuery);
    }
  };

  return createPortal(
    <div
      style={{ zIndex: OVERLAY_TIER_Z.TOAST + 30 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1.5px] flex items-start justify-center pt-[11vh] px-4 select-none"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search Tools and Settings"
        onMouseDown={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-xl border border-slate-300/95 bg-white shadow-2xl overflow-hidden flex flex-col"
      >
        {/* Header Input Bar */}
        <div className="flex items-center gap-2 px-3.5 py-2.5 border-b border-slate-200 bg-white">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (totalSelectableRows > 0) {
                  setActiveIndex((prev) => (prev + 1) % totalSelectableRows);
                }
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (totalSelectableRows > 0) {
                  setActiveIndex(
                    (prev) => (prev - 1 + totalSelectableRows) % totalSelectableRows
                  );
                }
              } else if (e.key === 'Enter') {
                e.preventDefault();
                if (totalSelectableRows > 0) {
                  triggerRowAt(activeIndex);
                }
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder="Search tools, ribbon actions & settings…"
            className="flex-1 min-w-0 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none select-text"
          />
          {query.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              title="Clear search"
              aria-label="Clear search"
              className="p-0.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <span className="px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200/80 text-[10px] font-semibold text-indigo-700 whitespace-nowrap shrink-0">
            Tools &amp; Settings
          </span>
        </div>

        {/* Results List */}
        <div className="max-h-[52vh] overflow-y-auto py-1.5">
          {!trimmedQuery && (
            <div className="px-3.5 pt-1 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              {recentCommandIds.length > 0 ? 'Recent & Popular' : 'Popular Tools & Settings'}
            </div>
          )}

          {results.length === 0 && trimmedQuery.length > 0 && (
            <div className="px-4 py-6 text-center">
              <div className="text-xs font-medium text-slate-700">
                No matching tools or settings for &ldquo;{trimmedQuery}&rdquo;
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Try another keyword (like &ldquo;straighten&rdquo;, &ldquo;shrink&rdquo;, or
                &ldquo;snap&rdquo;)
                {showPdfCrossLink ? ' or search inside the PDF below.' : '.'}
              </div>
            </div>
          )}

          {results.map((item, idx) => {
            const isSelected = idx === activeIndex;
            return (
              <button
                key={item.id}
                ref={(el) => {
                  itemRefs.current[idx] = el;
                }}
                type="button"
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => triggerRowAt(idx)}
                className={`w-full px-3.5 py-2 flex items-center justify-between gap-2.5 text-left transition-colors cursor-pointer ${
                  isSelected ? 'bg-blue-50/90 text-slate-950' : 'text-slate-800 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <span
                    className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold leading-none shrink-0 w-[52px] text-center ${
                      CATEGORY_BADGE_CLASSES[item.category]
                    }`}
                  >
                    {item.category}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-slate-900 truncate">
                      {item.title}
                    </div>
                    <div className="text-[10.5px] text-slate-500 truncate">{item.location}</div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {item.shortcut && (
                    <kbd className="px-1.5 py-0.5 rounded border border-slate-200 bg-slate-100 font-mono text-[10px] text-slate-600 leading-none">
                      {item.shortcut}
                    </kbd>
                  )}
                  {isSelected && (
                    <CornerDownLeft className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  )}
                </div>
              </button>
            );
          })}
        </div>

        {/* Cross-Link to PDF Text Search */}
        {showPdfCrossLink && (
          <div className="border-t border-slate-200 bg-slate-50/80 p-1.5">
            <button
              ref={(el) => {
                itemRefs.current[results.length] = el;
              }}
              type="button"
              onMouseEnter={() => setActiveIndex(results.length)}
              onClick={() => triggerRowAt(results.length)}
              className={`w-full px-2.5 py-2 rounded-lg flex items-center justify-between gap-2 text-left text-xs transition-colors cursor-pointer ${
                activeIndex === results.length
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'text-slate-700 hover:bg-slate-200/70 hover:text-slate-950'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <FileSearch
                  className={`w-3.5 h-3.5 shrink-0 ${
                    activeIndex === results.length ? 'text-blue-100' : 'text-blue-600'
                  }`}
                />
                <span className="truncate font-medium">
                  Search for &ldquo;{trimmedQuery}&rdquo; inside this PDF (Ctrl+F)
                </span>
              </span>
              <ArrowRight className="w-3.5 h-3.5 shrink-0" />
            </button>
          </div>
        )}

        {/* Footer Keyboard Hints */}
        <div className="flex items-center justify-between px-3.5 py-1.5 border-t border-slate-100 bg-slate-50 text-[10px] text-slate-500">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="px-1 py-0.5 rounded border border-slate-200 bg-white font-mono text-[9.5px] text-slate-600">
                ↑↓
              </kbd>{' '}
              Navigate
            </span>
            <span>
              <kbd className="px-1 py-0.5 rounded border border-slate-200 bg-white font-mono text-[9.5px] text-slate-600">
                Enter
              </kbd>{' '}
              Run
            </span>
            <span>
              <kbd className="px-1 py-0.5 rounded border border-slate-200 bg-white font-mono text-[9.5px] text-slate-600">
                Esc
              </kbd>{' '}
              Close
            </span>
          </div>
          <span className="font-mono text-[10px] text-slate-400">Ctrl+K</span>
        </div>
      </div>
    </div>,
    document.body
  );
};
