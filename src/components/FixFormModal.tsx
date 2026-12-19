import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  RotateCcw,
  Wand2,
  X,
} from 'lucide-react';
import type { FixFormTabState } from '../types/pdf';
import { OVERLAY_TIER_Z } from '../utils/uiStacking';

interface FixFormModalProps {
  open: boolean;
  numPages: number;
  currentPage: number;
  fixFormState?: FixFormTabState | null;
  isRunning: boolean;
  onRun: (customPageRange?: string) => void | Promise<void>;
  onRestore: () => void;
  onClose: () => void;
}

export const FixFormModal: React.FC<FixFormModalProps> = ({
  open,
  numPages,
  currentPage,
  fixFormState,
  isRunning,
  onRun,
  onRestore,
  onClose,
}) => {
  const [learnMoreOpen, setLearnMoreOpen] = useState(false);
  const [useSpecificPages, setUseSpecificPages] = useState(false);
  const [customPageRange, setCustomPageRange] = useState('');

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isRunning) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [open, isRunning, onClose]);

  if (!open) return null;

  const isApplied = Boolean(fixFormState?.applied);
  const summary = fixFormState?.summary;

  const handleRunClick = () => {
    if (isRunning) return;
    if (useSpecificPages) {
      const trimmed = customPageRange.trim();
      void onRun(trimmed || String(currentPage));
    } else {
      void onRun(undefined);
    }
  };

  return (
    <div
      className="fixed inset-0 flex items-center justify-center bg-slate-900/50 backdrop-blur-[1px] p-4"
      style={{ zIndex: OVERLAY_TIER_Z.TOAST - 10 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isRunning) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="fix-form-modal-title"
        data-search-target="fix-form-modal"
        className="w-full max-w-[460px] rounded-xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2.5 px-5 py-3.5 bg-amber-50/90 border-b border-amber-200/80">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-amber-100 border border-amber-300/70 flex items-center justify-center shrink-0">
              <Wand2 className="w-4 h-4 text-amber-700" />
            </div>
            <div className="min-w-0">
              <h3
                id="fix-form-modal-title"
                className="text-sm font-semibold text-slate-900 leading-tight"
              >
                Fix Form Layout
              </h3>
              <p className="text-[11px] text-amber-800/90 leading-tight mt-0.5">
                Adjust single-line text fields to match the printed form
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isRunning}
            onClick={onClose}
            aria-label="Close"
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-amber-100/70 transition-colors disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="px-5 py-4 space-y-3.5 text-xs text-slate-700 leading-relaxed">
          {/* Concise notice */}
          <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2.5 text-slate-700">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <p className="text-[11.5px] leading-relaxed">
              Fix Form adjusts the vertical alignment, box height, font size, and text alignment of
              existing single-line text fields so your typing lines up cleanly with the printed form.{' '}
              <span className="font-medium text-slate-900">
                The original form author did not intend for these changes.
              </span>
            </p>
          </div>

          {/* Collapsible Learn more disclosure */}
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 overflow-hidden">
            <button
              type="button"
              onClick={() => setLearnMoreOpen((v) => !v)}
              aria-expanded={learnMoreOpen}
              className="w-full flex items-center justify-between gap-2 px-3 py-2 text-[11.5px] font-medium text-slate-700 hover:text-slate-950 hover:bg-slate-100/70 transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-1.5">
                {learnMoreOpen ? (
                  <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                )}
                <span>Learn more</span>
              </span>
              <span className="text-[10.5px] text-slate-400">
                {learnMoreOpen ? 'Hide details' : 'When to use & safety'}
              </span>
            </button>
            {learnMoreOpen && (
              <ul className="px-4 pb-3 pt-1 space-y-1.5 text-[11px] text-slate-600 list-disc list-outside ml-2 border-t border-slate-200/70">
                <li>
                  Safe for printing, saving a flattened copy, or emailing a completed PDF when you
                  don&apos;t need to return exact original field coordinates to the author&apos;s
                  automated intake software.
                </li>
                <li>
                  Skip or revert if the PDF is digitally signed or certified, or will be parsed by
                  coordinate-sensitive software.
                </li>
                <li>
                  Never adds or deletes fields, and never modifies typed text, field names,
                  calculations, dropdowns, checkboxes, or tab order.
                </li>
                <li>
                  Reversible anytime: you can fill out the entire form and still restore the
                  original layout without losing anything you typed.
                </li>
              </ul>
            )}
          </div>

          {/* Applied state & change summary */}
          {isApplied && summary && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3.5 py-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-emerald-900 font-semibold text-[11.5px]">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>
                    Form layout adjusted ({summary.totalFixed}{' '}
                    {summary.totalFixed === 1 ? 'field' : 'fields'} across{' '}
                    {summary.pagesProcessed} {summary.pagesProcessed === 1 ? 'page' : 'pages'})
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[11px] text-emerald-950/90">
                <div className="flex items-center justify-between rounded bg-white/80 border border-emerald-200/70 px-2 py-1">
                  <span className="text-slate-600">Baseline snaps</span>
                  <span className="font-semibold tabular-nums">{summary.baselineSnapped}</span>
                </div>
                <div className="flex items-center justify-between rounded bg-white/80 border border-emerald-200/70 px-2 py-1">
                  <span className="text-slate-600">Font sizes</span>
                  <span className="font-semibold tabular-nums">{summary.fontAdjusted}</span>
                </div>
                <div className="flex items-center justify-between rounded bg-white/80 border border-emerald-200/70 px-2 py-1">
                  <span className="text-slate-600">Box heights</span>
                  <span className="font-semibold tabular-nums">{summary.heightAdjusted}</span>
                </div>
                <div className="flex items-center justify-between rounded bg-white/80 border border-emerald-200/70 px-2 py-1">
                  <span className="text-slate-600">Alignments</span>
                  <span className="font-semibold tabular-nums">{summary.alignmentAdjusted}</span>
                </div>
              </div>
              <button
                type="button"
                disabled={isRunning}
                onClick={onRestore}
                className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-md border border-emerald-400 bg-white hover:bg-emerald-100/70 text-emerald-900 text-xs font-semibold shadow-2xs transition-colors disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                <span>Restore Original Layout (Keep Typed Text)</span>
              </button>
            </div>
          )}

          {/* Subtle page scope selector (defaults silently to All pages) */}
          {numPages > 1 && (
            <div className="pt-0.5">
              {!useSpecificPages ? (
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span>Applies to all {numPages} pages</span>
                  <button
                    type="button"
                    disabled={isRunning}
                    onClick={() => setUseSpecificPages(true)}
                    className="text-blue-600 hover:text-blue-700 hover:underline font-medium disabled:opacity-40 cursor-pointer"
                  >
                    Specific pages...
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2">
                  <label
                    htmlFor="fix-form-page-range"
                    className="text-[11px] font-medium text-slate-700 whitespace-nowrap"
                  >
                    Pages:
                  </label>
                  <input
                    id="fix-form-page-range"
                    type="text"
                    value={customPageRange}
                    disabled={isRunning}
                    onChange={(e) => setCustomPageRange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleRunClick();
                      }
                    }}
                    placeholder={`e.g. 1, 3-5 (1-${numPages})`}
                    autoFocus
                    className="flex-1 min-w-0 px-2 py-1 text-[11.5px] bg-white border border-slate-300 rounded text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                  />
                  <button
                    type="button"
                    disabled={isRunning}
                    onClick={() => {
                      setUseSpecificPages(false);
                      setCustomPageRange('');
                    }}
                    className="text-[11px] text-slate-500 hover:text-slate-800 whitespace-nowrap cursor-pointer"
                  >
                    All pages
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-5 py-3 bg-slate-50 border-t border-slate-200">
          <button
            type="button"
            disabled={isRunning}
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 transition-colors disabled:opacity-40 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isRunning}
            onClick={handleRunClick}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white shadow-xs transition-colors disabled:opacity-60 cursor-pointer"
          >
            {isRunning ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span>Fixing Form...</span>
              </>
            ) : (
              <>
                <Wand2 className="w-3.5 h-3.5 shrink-0" />
                <span>{isApplied ? 'Re-run Fix Form' : 'Fix Form'}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
