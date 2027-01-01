import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  FolderOpen,
  Loader2,
  Pilcrow,
  Search,
  Sparkles,
  SquarePen,
  Type,
  X,
} from 'lucide-react';
import {
  FlatEditMutationResult,
  FlatGlyphCheckResult,
  FlatJoinParagraphRequest,
  FlatTextLineObject,
  FlatUpdateTextLineRequest,
  SystemFontEntry,
  getDesktopBridge,
} from '../utils/desktopBridge';
import { sortFlatTextLinesTopToBottom } from '../utils/flatEditConversion';
import { runFlatEditSerialized } from '../utils/flatEditMutex';
import { OVERLAY_TIER_Z } from '../utils/uiStacking';

export interface MissingGlyphFontModalRequest {
  docKey?: string;
  pageNumber: number;
  line: FlatTextLineObject;
  newText: string;
  errorMessage?: string;
  selectionRange?: { start: number; end: number } | null;
  isParagraph?: boolean;
  paragraphRequest?: FlatJoinParagraphRequest | null;
  pendingStylePatch?: {
    fontSizePt?: number | null;
    fillColorHex?: string | null;
    bold?: boolean | null;
    italic?: boolean | null;
    letterSpacingPt?: number | null;
    align?: 'left' | 'center' | 'right';
  } | null;
  mode?: 'missing-glyphs' | 'missing-font-variant';
  requestedVariantLabel?: string;
  onCommittedSuccess?: () => void;
}

export interface MissingGlyphFontModalProps {
  request: MissingGlyphFontModalRequest | null;
  docKey: string | null;
  systemFonts: SystemFontEntry[];
  onEnsureSystemFonts: (forceRefresh?: boolean) => Promise<SystemFontEntry[]>;
  onLoadCustomFontFile: () => Promise<SystemFontEntry | null>;
  onCommitMutation: (
    pageNumber: number,
    result: FlatEditMutationResult,
    label?: string,
    targetDocKey?: string
  ) => Promise<void>;
  onSharedFormError: () => void;
  onClose: () => void;
}

function formatWeightBadge(font: SystemFontEntry): string {
  const parts: string[] = [];
  if (font.weight >= 700) parts.push('Bold');
  else if (font.weight >= 600) parts.push('SemiBold');
  else if (font.weight <= 300) parts.push('Light');
  else parts.push('Regular');
  if (font.italic) parts.push('Italic');
  return parts.join(' ');
}

function getFontDisplayName(font: SystemFontEntry): string {
  return font.displayName || font.family;
}

function getCompactStretchBadge(font: SystemFontEntry): string | null {
  if (!font.stretch || font.stretch.toLowerCase() === 'normal') return null;
  const label = getFontDisplayName(font).toLowerCase();
  if (label.includes(font.stretch.toLowerCase())) return null;
  return font.stretch;
}

function formatMissingCharLabel(ch: string): string {
  if (ch === ' ') return 'Space';
  if (ch === '\t') return 'Tab';
  if (ch === '\u00A0') return 'NBSP';
  return ch;
}

export const MissingGlyphFontModal: React.FC<MissingGlyphFontModalProps> = ({
  request,
  docKey,
  systemFonts,
  onEnsureSystemFonts,
  onLoadCustomFontFile,
  onCommitMutation,
  onSharedFormError,
  onClose,
}) => {
  const [loadingCheck, setLoadingCheck] = useState(false);
  const [checkResult, setCheckResult] = useState<FlatGlyphCheckResult | null>(null);
  const [scope, setScope] = useState<'whole-block' | 'missing-chars' | 'selection'>('whole-block');
  const [selectedFontId, setSelectedFontId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [loadingCustomFont, setLoadingCustomFont] = useState(false);
  const [applying, setApplying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const hasValidSelection = Boolean(
    request &&
      !request.isParagraph &&
      request.selectionRange &&
      request.selectionRange.end > request.selectionRange.start
  );

  // Close on Escape
  useEffect(() => {
    if (!request) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !applying) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [request, applying, onClose]);

  // Run flatEditCheckGlyphs and lazily load system fonts whenever modal opens for a new request
  useEffect(() => {
    if (!request || !docKey) {
      setCheckResult(null);
      setSelectedFontId(null);
      setSearchQuery('');
      setErrorMsg(null);
      return;
    }

    let cancelled = false;
    setLoadingCheck(true);
    setCheckResult(null);
    setErrorMsg(null);
    setSearchQuery('');
    setScope('whole-block');

    const run = async () => {
      try {
        const fontsPromise = onEnsureSystemFonts();
        const desktop = getDesktopBridge();
        const primaryObjectPath = request.line.objectPaths[0] ?? [];
        const checkPromise =
          desktop?.flatEditCheckGlyphs && primaryObjectPath.length > 0
            ? desktop
                .flatEditCheckGlyphs(
                  docKey,
                  request.pageNumber - 1,
                  primaryObjectPath,
                  request.newText
                )
                .catch((err) => {
                  console.warn('[HezPDF] flatEditCheckGlyphs failed:', err);
                  return null;
                })
            : Promise.resolve(null);

        const [fonts, result] = await Promise.all([fontsPromise, checkPromise]);
        if (cancelled) return;
        setCheckResult(result);

        if (request.mode === 'missing-font-variant') {
          const wantBold = Boolean(request.pendingStylePatch?.bold);
          const wantItalic = Boolean(request.pendingStylePatch?.italic);
          const variantMatch =
            result?.closestMatches.find(
              (f) => (f.weight >= 600) === wantBold && f.italic === wantItalic
            ) ??
            fonts.find((f) => (f.weight >= 600) === wantBold && f.italic === wantItalic) ??
            result?.closestMatches[0] ??
            fonts[0] ??
            null;
          setSelectedFontId(variantMatch?.id ?? null);
        } else {
          const defaultFont =
            result?.exactLocalMatch ??
            result?.closestMatches[0] ??
            fonts[0] ??
            null;
          setSelectedFontId(defaultFont?.id ?? null);
        }
      } finally {
        if (!cancelled) {
          setLoadingCheck(false);
        }
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [request, docKey, onEnsureSystemFonts]);

  const closestMatches = useMemo(() => checkResult?.closestMatches ?? [], [checkResult]);
  const closestIdSet = useMemo(() => new Set(closestMatches.map((f) => f.id)), [closestMatches]);

  const filteredFonts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const qCompact = q.replace(/\s+/g, '');
    const sorted = [...systemFonts].sort((a, b) => {
      if (a.source !== b.source) return a.source === 'custom' ? -1 : 1;
      const fam = getFontDisplayName(a).localeCompare(getFontDisplayName(b));
      if (fam !== 0) return fam;
      if (a.weight !== b.weight) return a.weight - b.weight;
      return Number(a.italic) - Number(b.italic);
    });
    if (!q) return sorted;
    return sorted.filter((f) => {
      const candidates = [
        f.displayName || '',
        f.family,
        f.stretch || '',
        f.postScriptName,
        formatWeightBadge(f),
      ];
      return candidates.some((val) => {
        if (!val) return false;
        const lower = val.toLowerCase();
        return lower.includes(q) || lower.replace(/\s+/g, '').includes(qCompact);
      });
    });
  }, [systemFonts, searchQuery]);

  const selectedFont = useMemo(() => {
    if (!selectedFontId) return null;
    return (
      closestMatches.find((f) => f.id === selectedFontId) ??
      systemFonts.find((f) => f.id === selectedFontId) ??
      null
    );
  }, [selectedFontId, closestMatches, systemFonts]);

  if (!request) return null;

  const originalFontLabel =
    checkResult?.fontName || request.line.fontName || request.line.rawFontName || 'PDF Font';
  const missingChars = checkResult?.missingChars ?? [];
  const hasMissingChars = missingChars.length > 0;
  const isEmbeddedFont = Boolean(checkResult?.isEmbedded);
  const isVariantMode = request.mode === 'missing-font-variant';

  const handleLoadFontFile = async () => {
    if (loadingCustomFont || applying) return;
    setLoadingCustomFont(true);
    setErrorMsg(null);
    try {
      const loaded = await onLoadCustomFontFile();
      if (loaded) {
        setSelectedFontId(loaded.id);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? 'Failed to load font file');
      setErrorMsg(msg);
    } finally {
      setLoadingCustomFont(false);
    }
  };

  const handleApply = async () => {
    const effectiveDocKey = request.docKey ?? docKey;
    if (!effectiveDocKey || !selectedFontId || applying) return;
    const desktop = getDesktopBridge();
    if (!desktop) return;

    setApplying(true);
    setErrorMsg(null);
    try {
      await runFlatEditSerialized(effectiveDocKey, async () => {
        let result: FlatEditMutationResult;
        if (request.isParagraph && request.paragraphRequest) {
          if (!desktop.flatEditJoinParagraph) {
            throw new Error('Paragraph editing is unavailable in this environment.');
          }
          const paragraphReq: FlatJoinParagraphRequest = {
            ...request.paragraphRequest,
            fontId: selectedFontId,
          };
          result = await desktop.flatEditJoinParagraph(
            effectiveDocKey,
            request.pageNumber - 1,
            paragraphReq
          );
        } else {
          if (!desktop.flatEditUpdateTextLine) {
            throw new Error('Text line editing is unavailable in this environment.');
          }
          const patch = request.pendingStylePatch;
          const updateReq: FlatUpdateTextLineRequest = {
            objectPaths: request.line.objectPaths,
            newText: request.newText,
            align: patch?.align ?? request.line.detectedAlign,
            fontId: selectedFontId,
            replacementScope: scope,
            selectionStart:
              scope === 'selection' && request.selectionRange ? request.selectionRange.start : null,
            selectionEnd:
              scope === 'selection' && request.selectionRange ? request.selectionRange.end : null,
            fontSizePt: patch?.fontSizePt ?? null,
            fillColorHex: patch?.fillColorHex ?? null,
            bold: patch?.bold ?? null,
            italic: patch?.italic ?? null,
            letterSpacingPt: patch?.letterSpacingPt ?? null,
          };
          result = await desktop.flatEditUpdateTextLine(
            effectiveDocKey,
            request.pageNumber - 1,
            updateReq
          );
        }
        await onCommitMutation(
          request.pageNumber,
          result,
          request.isParagraph
            ? 'Join flat PDF lines into paragraph'
            : isVariantMode
            ? 'Apply replacement font style'
            : 'Replace flat PDF font',
          effectiveDocKey
        );
      });
      request.onCommittedSuccess?.();
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (msg.includes('SHARED_FORM_XOBJECT')) {
        onClose();
        onSharedFormError();
        return;
      }
      setErrorMsg(msg || 'Failed to apply replacement font.');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 flex items-center justify-center bg-slate-900/50 backdrop-blur-[1px] p-4"
      style={{ zIndex: OVERLAY_TIER_Z.TOAST - 5 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !applying) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="flat-missing-glyph-modal-title"
        className="w-full max-w-[540px] max-h-[88vh] flex flex-col rounded-xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-indigo-200/80 bg-indigo-50/90 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg border border-indigo-300/70 bg-indigo-100 text-indigo-700 flex items-center justify-center shrink-0">
              <Type className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3
                id="flat-missing-glyph-modal-title"
                className="text-sm font-semibold text-slate-900 leading-tight"
              >
                {isVariantMode
                  ? `Choose Replacement Font (${request.requestedVariantLabel || 'Style'})`
                  : hasMissingChars
                  ? 'Font Missing Required Characters'
                  : 'Choose Replacement Font'}
              </h3>
              <p className="text-[11px] text-slate-600 leading-tight mt-0.5 truncate">
                Original PDF font:{' '}
                <span className="font-semibold text-slate-800">{originalFontLabel}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={applying}
            onClick={onClose}
            aria-label="Close"
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-black/5 transition-colors cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {loadingCheck ? (
            <div className="flex items-center justify-center gap-2.5 py-6 text-xs text-slate-600">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
              <span>Inspecting PDF font glyphs &amp; matching installed fonts...</span>
            </div>
          ) : (
            <>
              {/* Accurate Explanation & Missing Character Chips */}
              {!isVariantMode ? (
                <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 space-y-2">
                  <div className="flex items-start gap-2 text-[12px] text-amber-950 leading-snug">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      {hasMissingChars && isEmbeddedFont ? (
                        <>
                          The embedded subset for <strong>{originalFontLabel}</strong> does not
                          include glyphs for these characters. Choose a replacement font below to
                          embed cleanly.
                        </>
                      ) : hasMissingChars ? (
                        <>
                          The PDF font <strong>{originalFontLabel}</strong> does not have glyphs
                          available for these characters. Choose a replacement font below to embed
                          cleanly.
                        </>
                      ) : (
                        <>
                          The PDF font <strong>{originalFontLabel}</strong> cannot be edited in
                          place directly. Choose a replacement font below to apply your changes
                          cleanly.
                        </>
                      )}
                    </span>
                  </div>
                  {hasMissingChars && (
                    <div className="flex flex-wrap gap-1.5 pl-6">
                      {missingChars.map((ch, idx) => (
                        <span
                          key={`${ch}-${idx}`}
                          className="inline-flex items-center justify-center min-w-[24px] h-[22px] px-1.5 rounded border border-red-300 bg-red-50 text-red-800 font-mono text-[11.5px] font-semibold"
                        >
                          {formatMissingCharLabel(ch)}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 flex items-start gap-2 text-[12px] text-amber-950 leading-snug">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    Select an installed or custom font face to apply{' '}
                    <strong>{request.requestedVariantLabel || 'the requested style'}</strong> to this
                    flat PDF text line.
                  </span>
                </div>
              )}

              {/* Replacement Scope Radio Selector (single-line only) */}
              {!request.isParagraph && (
                <div className="space-y-1.5">
                  <label className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Replacement Scope
                  </label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        {
                          id: 'whole-block' as const,
                          label: 'Whole text block',
                          disabled: false,
                        },
                        {
                          id: 'missing-chars' as const,
                          label: 'Only missing chars',
                          disabled: isVariantMode || !hasMissingChars,
                        },
                        {
                          id: 'selection' as const,
                          label: 'Selected text only',
                          disabled: !hasValidSelection,
                        },
                      ] as const
                    ).map((opt) => {
                      const active = scope === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={opt.disabled}
                          onClick={() => setScope(opt.id)}
                          className={`flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md border text-[11.5px] font-medium transition-colors ${
                            opt.disabled
                              ? 'border-slate-200 bg-slate-50 text-slate-400 cursor-not-allowed'
                              : active
                              ? 'border-blue-500 bg-blue-50 text-blue-700 font-semibold cursor-pointer'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer'
                          }`}
                        >
                          <span
                            className={`w-3 h-3 rounded-full border flex items-center justify-center shrink-0 ${
                              active ? 'border-blue-600 bg-blue-600' : 'border-slate-300 bg-white'
                            }`}
                          >
                            {active && <span className="w-1.5 h-1.5 rounded-full bg-white" />}
                          </span>
                          <span className="truncate">{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Closest Matches Quick-Pick */}
              {closestMatches.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
                    <span>Closest Matches</span>
                  </div>
                  <div className="grid grid-cols-1 gap-1">
                    {closestMatches.slice(0, 5).map((font) => {
                      const active = selectedFontId === font.id;
                      const stretchBadge = getCompactStretchBadge(font);
                      return (
                        <button
                          key={font.id}
                          type="button"
                          onClick={() => setSelectedFontId(font.id)}
                          className={`flex items-center justify-between gap-2 px-3 py-1.5 rounded-md border text-left transition-colors cursor-pointer ${
                            active
                              ? 'border-blue-500 bg-blue-50 text-blue-900'
                              : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                          }`}
                        >
                          <div className="min-w-0 flex items-center gap-2">
                            <span className="text-xs font-semibold truncate">
                              {getFontDisplayName(font)}
                            </span>
                            {stretchBadge && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-600 shrink-0">
                                {stretchBadge}
                              </span>
                            )}
                            <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-600 shrink-0">
                              {formatWeightBadge(font)}
                            </span>
                            {font.source === 'custom' && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-100 border border-indigo-200 text-indigo-700 font-semibold shrink-0">
                                Custom
                              </span>
                            )}
                          </div>
                          {active && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* All Installed & Custom Fonts */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Installed &amp; Custom Fonts ({filteredFonts.length})
                  </span>
                  <button
                    type="button"
                    disabled={loadingCustomFont || applying}
                    onClick={() => void handleLoadFontFile()}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {loadingCustomFont ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <FolderOpen className="w-3 h-3 text-blue-600" />
                    )}
                    <span>Load .ttf / .otf File...</span>
                  </button>
                </div>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search system or custom fonts..."
                    className="w-full h-8 pl-8 pr-3 rounded-md border border-slate-300 bg-white text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div className="max-h-44 overflow-y-auto rounded-md border border-slate-200 divide-y divide-slate-100 bg-white">
                  {filteredFonts.length === 0 ? (
                    <div className="px-3 py-4 text-center text-xs text-slate-500">
                      No matching fonts found. Try loading a .ttf or .otf file.
                    </div>
                  ) : (
                    filteredFonts.map((font) => {
                      const active = selectedFontId === font.id;
                      const stretchBadge = getCompactStretchBadge(font);
                      return (
                        <button
                          key={font.id}
                          type="button"
                          onClick={() => setSelectedFontId(font.id)}
                          className={`w-full flex items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                            active
                              ? 'bg-blue-50 text-blue-800 font-semibold'
                              : 'text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <div className="min-w-0 flex items-center gap-1.5">
                            <span className="truncate">{getFontDisplayName(font)}</span>
                            {stretchBadge && (
                              <span className="text-[9.5px] px-1 py-0.5 rounded bg-slate-100 text-slate-600 font-medium shrink-0">
                                {stretchBadge}
                              </span>
                            )}
                            <span className="text-[10.5px] text-slate-500 shrink-0">
                              ({formatWeightBadge(font)})
                            </span>
                            {font.source === 'custom' && (
                              <span className="text-[9.5px] px-1 py-0.5 rounded bg-indigo-100 text-indigo-700 font-semibold shrink-0">
                                Custom
                              </span>
                            )}
                            {closestIdSet.has(font.id) && (
                              <span className="text-[9.5px] px-1 py-0.5 rounded bg-emerald-100 text-emerald-700 font-semibold shrink-0">
                                Match
                              </span>
                            )}
                          </div>
                          {active && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {errorMsg && (
                <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                  {errorMsg}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 px-5 py-3 bg-slate-50 border-t border-slate-200/80 shrink-0">
          <div className="text-[11px] text-slate-500 truncate min-w-0">
            {selectedFont ? (
              <>
                Selected:{' '}
                <span className="font-semibold text-slate-700">
                  {getFontDisplayName(selectedFont)}
                </span>{' '}
                <span>({formatWeightBadge(selectedFont)})</span>
              </>
            ) : (
              'Select a replacement font'
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={applying}
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-md border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={loadingCheck || applying || !selectedFontId}
              onClick={() => void handleApply()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md border border-blue-600 bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {applying && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Apply Font</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// Compact Mixed-Style Confirmation Modal for Join into Paragraph
// ============================================================================

export interface JoinParagraphMixedStyleModalProps {
  open: boolean;
  pageNumber: number;
  selectedLines: FlatTextLineObject[];
  onConfirmJoinNative: () => void;
  onConvertToRichTextbox: (pageNumber: number, lines: FlatTextLineObject[]) => Promise<void>;
  onClose: () => void;
}

export const JoinParagraphMixedStyleModal: React.FC<JoinParagraphMixedStyleModalProps> = ({
  open,
  pageNumber,
  selectedLines,
  onConfirmJoinNative,
  onConvertToRichTextbox,
  onClose,
}) => {
  const sortedLines = useMemo(() => sortFlatTextLinesTopToBottom(selectedLines), [selectedLines]);
  const primaryLine = sortedLines[0] ?? null;
  const [converting, setConverting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setErrorMsg(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !converting) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, converting, onClose]);

  if (!open || sortedLines.length < 2 || !primaryLine) return null;

  const primarySummaryParts: string[] = [
    primaryLine.fontName || primaryLine.rawFontName || 'PDF Font',
    `${Math.round((primaryLine.fontSizePt || 12) * 10) / 10}pt`,
  ];
  if (primaryLine.isBold) primarySummaryParts.push('Bold');
  if (primaryLine.isItalic) primarySummaryParts.push('Italic');
  if (primaryLine.fillColorHex) primarySummaryParts.push(primaryLine.fillColorHex.toUpperCase());
  const primarySummary = primarySummaryParts.join(', ');

  const handleConvert = async () => {
    if (converting) return;
    setConverting(true);
    setErrorMsg(null);
    try {
      await onConvertToRichTextbox(pageNumber, sortedLines);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      setErrorMsg(msg || 'Failed to convert selected lines to Rich Textbox.');
    } finally {
      setConverting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 flex items-center justify-center bg-slate-900/50 backdrop-blur-[1px] p-4"
      style={{ zIndex: OVERLAY_TIER_Z.TOAST - 8 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !converting) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="flat-join-mixed-style-title"
        className="w-full max-w-[470px] rounded-xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2.5 px-5 py-3.5 border-b border-amber-200/80 bg-amber-50/90">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg border border-amber-300/70 bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3
                id="flat-join-mixed-style-title"
                className="text-sm font-semibold text-slate-900 leading-tight"
              >
                Mixed Text Styles Detected
              </h3>
              <p className="text-[11px] text-slate-600 leading-tight mt-0.5 truncate">
                {sortedLines.length} lines selected on Page {pageNumber}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={converting}
            onClick={onClose}
            aria-label="Close"
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-black/5 transition-colors cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="px-5 py-4 space-y-3 text-[12.5px] leading-relaxed text-slate-700">
          <p>
            The selected lines use different fonts, sizes, weights, or colors. Native flat PDF
            paragraphs use a single unified style (<strong>{primarySummary}</strong>).
          </p>
          <p className="text-[12px] text-slate-600">
            Choose whether to unify their style and edit inline on the PDF page, or convert them to
            a Rich Textbox annotation to preserve every line&apos;s individual formatting.
          </p>

          {errorMsg && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {errorMsg}
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="flex flex-col gap-2 px-5 py-3.5 bg-slate-50 border-t border-slate-200/80">
          <button
            type="button"
            disabled={converting}
            onClick={() => {
              onClose();
              onConfirmJoinNative();
            }}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-md border border-blue-600 bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50"
          >
            <Pilcrow className="w-3.5 h-3.5 shrink-0" />
            <span>Join as Native Flat PDF (Unify Style)</span>
          </button>
          <button
            type="button"
            disabled={converting}
            onClick={() => void handleConvert()}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-md border border-slate-300 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
          >
            {converting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <SquarePen className="w-3.5 h-3.5 text-blue-600 shrink-0" />
            )}
            <span>Convert to Rich Textbox (Keep Mixed Styles)</span>
          </button>
          <button
            type="button"
            disabled={converting}
            onClick={onClose}
            className="w-full px-3 py-1.5 rounded-md text-xs font-medium text-slate-500 hover:text-slate-700 hover:bg-slate-200/60 transition-colors cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
};
