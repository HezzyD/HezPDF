import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  AlignCenter,
  AlignLeft,
  AlignRight,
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
import {
  computeMedianFlatLineStepPt,
  hasMixedFlatTextStyles,
  sortFlatTextLinesTopToBottom,
} from '../utils/flatEditConversion';
import { OVERLAY_TIER_Z } from '../utils/uiStacking';

export interface MissingGlyphFontModalRequest {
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
    label?: string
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
    const sorted = [...systemFonts].sort((a, b) => {
      if (a.source !== b.source) return a.source === 'custom' ? -1 : 1;
      const fam = a.family.localeCompare(b.family);
      if (fam !== 0) return fam;
      if (a.weight !== b.weight) return a.weight - b.weight;
      return Number(a.italic) - Number(b.italic);
    });
    if (!q) return sorted;
    return sorted.filter(
      (f) =>
        f.family.toLowerCase().includes(q) ||
        f.postScriptName.toLowerCase().includes(q) ||
        formatWeightBadge(f).toLowerCase().includes(q)
    );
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
    checkResult?.fontName || request.line.fontName || request.line.rawFontName || 'Embedded Font';
  const missingChars = checkResult?.missingChars ?? [];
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
    if (!docKey || !selectedFontId || applying) return;
    const desktop = getDesktopBridge();
    if (!desktop) return;

    setApplying(true);
    setErrorMsg(null);
    try {
      let result: FlatEditMutationResult;
      if (request.isParagraph && request.paragraphRequest) {
        if (!desktop.flatEditJoinParagraph) {
          throw new Error('Paragraph editing is unavailable in this environment.');
        }
        const paragraphReq: FlatJoinParagraphRequest = {
          ...request.paragraphRequest,
          fontId: selectedFontId,
        };
        result = await desktop.flatEditJoinParagraph(docKey, request.pageNumber - 1, paragraphReq);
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
        result = await desktop.flatEditUpdateTextLine(docKey, request.pageNumber - 1, updateReq);
      }
      await onCommitMutation(
        request.pageNumber,
        result,
        isVariantMode ? 'Apply replacement font style' : 'Replace flat PDF font'
      );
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
                  : 'Font Missing Required Characters'}
              </h3>
              <p className="text-[11px] text-slate-600 leading-tight mt-0.5 truncate">
                Original PDF font: <span className="font-semibold text-slate-800">{originalFontLabel}</span>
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
              <span>Inspecting embedded font glyphs &amp; matching installed fonts...</span>
            </div>
          ) : (
            <>
              {/* Explanation & Missing Character Chips */}
              {!isVariantMode ? (
                <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 space-y-2">
                  <div className="flex items-start gap-2 text-[12px] text-amber-950 leading-snug">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      The embedded subset for <strong>{originalFontLabel}</strong> does not include
                      glyphs for {missingChars.length > 0 ? 'these characters' : 'some characters in your text'}.
                      Choose a replacement font below to embed cleanly.
                    </span>
                  </div>
                  {missingChars.length > 0 && (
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
                          disabled: isVariantMode,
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
                            <span className="text-xs font-semibold truncate">{font.family}</span>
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
                            <span className="truncate">{font.family}</span>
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
                Selected: <span className="font-semibold text-slate-700">{selectedFont.family}</span>{' '}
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
// Join into Paragraph Modal
// ============================================================================

export interface JoinParagraphModalProps {
  open: boolean;
  docKey: string | null;
  pageNumber: number;
  selectedLines: FlatTextLineObject[];
  pageWidthPt: number;
  pageHeightPt: number;
  onCommitMutation: (
    pageNumber: number,
    result: FlatEditMutationResult,
    label?: string
  ) => Promise<void>;
  onConvertToRichTextbox: (pageNumber: number, lines: FlatTextLineObject[]) => Promise<void>;
  onMissingGlyphs: (req: MissingGlyphFontModalRequest) => void;
  onSharedFormError: () => void;
  onClose: () => void;
}

export const JoinParagraphModal: React.FC<JoinParagraphModalProps> = ({
  open,
  docKey,
  pageNumber,
  selectedLines,
  pageWidthPt,
  pageHeightPt,
  onCommitMutation,
  onConvertToRichTextbox,
  onMissingGlyphs,
  onSharedFormError,
  onClose,
}) => {
  const sortedLines = useMemo(() => sortFlatTextLinesTopToBottom(selectedLines), [selectedLines]);
  const primaryLine = sortedLines[0] ?? null;
  const mixedStyles = useMemo(() => hasMixedFlatTextStyles(sortedLines), [sortedLines]);

  const [draftText, setDraftText] = useState('');
  const [align, setAlign] = useState<'left' | 'center' | 'right'>('left');
  const [lineHeightPt, setLineHeightPt] = useState<string>('14');
  const [maxWidthPt, setMaxWidthPt] = useState<number>(400);
  const [submitting, setSubmitting] = useState(false);
  const [converting, setConverting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open || sortedLines.length < 2) return;
    const safePageW = Number.isFinite(pageWidthPt) && pageWidthPt > 0 ? pageWidthPt : 612;
    const safePageH = Number.isFinite(pageHeightPt) && pageHeightPt > 0 ? pageHeightPt : 792;

    setDraftText(sortedLines.map((l) => l.text).join('\n'));
    setAlign(sortedLines[0].detectedAlign);

    let minX = Infinity;
    let maxX = -Infinity;
    for (const l of sortedLines) {
      if (l.boundsNorm.x < minX) minX = l.boundsNorm.x;
      if (l.boundsNorm.x + l.boundsNorm.width > maxX) maxX = l.boundsNorm.x + l.boundsNorm.width;
    }
    const spanPt = Math.max(48, Math.round((maxX - minX) * safePageW * 10) / 10);
    setMaxWidthPt(spanPt);

    const medianStep = computeMedianFlatLineStepPt(sortedLines, safePageH);
    const defaultLh =
      medianStep !== null
        ? Math.max(6, Math.round(medianStep * 10) / 10)
        : Math.max(8, Math.round((sortedLines[0].fontSizePt || 12) * 1.25 * 10) / 10);
    setLineHeightPt(String(defaultLh));
    setErrorMsg(null);
  }, [open, sortedLines, pageWidthPt, pageHeightPt]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting && !converting) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, submitting, converting, onClose]);

  if (!open || sortedLines.length < 2 || !primaryLine) return null;

  const primarySummaryParts: string[] = [
    primaryLine.fontName || primaryLine.rawFontName || 'PDF Font',
    `${Math.round((primaryLine.fontSizePt || 12) * 10) / 10}pt`,
  ];
  if (primaryLine.isBold) primarySummaryParts.push('Bold');
  if (primaryLine.isItalic) primarySummaryParts.push('Italic');
  if (primaryLine.fillColorHex) primarySummaryParts.push(primaryLine.fillColorHex.toUpperCase());
  const primarySummary = primarySummaryParts.join(', ');

  const handleJoinNative = async () => {
    if (!docKey || submitting || converting) return;
    const desktop = getDesktopBridge();
    if (!desktop?.flatEditJoinParagraph) return;

    const parsedLh = Number.parseFloat(lineHeightPt);
    const effectiveLh =
      Number.isFinite(parsedLh) && parsedLh >= 4
        ? parsedLh
        : Math.max(8, (primaryLine.fontSizePt || 12) * 1.25);

    const req: FlatJoinParagraphRequest = {
      lineObjectPaths: sortedLines.map((l) => l.objectPaths),
      newText: draftText,
      maxWidthPt: maxWidthPt > 0 ? maxWidthPt : null,
      lineHeightPt: effectiveLh,
      align,
    };

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const result = await desktop.flatEditJoinParagraph(docKey, pageNumber - 1, req);
      await onCommitMutation(pageNumber, result, 'Join flat PDF lines into paragraph');
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (msg.includes('SHARED_FORM_XOBJECT')) {
        onClose();
        onSharedFormError();
        return;
      }
      if (msg.includes('MISSING_GLYPHS')) {
        onClose();
        onMissingGlyphs({
          pageNumber,
          line: primaryLine,
          newText: draftText,
          errorMessage: msg,
          isParagraph: true,
          paragraphRequest: req,
        });
        return;
      }
      setErrorMsg(msg || 'Failed to join lines into a flat PDF paragraph.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConvertRichTextbox = async () => {
    if (submitting || converting) return;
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
        if (e.target === e.currentTarget && !submitting && !converting) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="flat-join-paragraph-modal-title"
        className="w-full max-w-[540px] max-h-[88vh] flex flex-col rounded-xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-200 bg-slate-50 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 flex items-center justify-center shrink-0">
              <Pilcrow className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3
                id="flat-join-paragraph-modal-title"
                className="text-sm font-semibold text-slate-900 leading-tight"
              >
                Join {sortedLines.length} Lines into Paragraph
              </h3>
              <p className="text-[11px] text-slate-600 leading-tight mt-0.5 truncate">
                Page {pageNumber} · Reflow selected flat PDF lines as one block
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting || converting}
            onClick={onClose}
            aria-label="Close"
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-black/5 transition-colors cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
          {mixedStyles && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-3 space-y-2.5">
              <div className="flex items-start gap-2 text-[12px] text-amber-950 leading-snug">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <p>
                    Selected lines have mixed fonts, sizes, or colors. Native flat PDF paragraphs
                    use one unified style (<strong>{primarySummary}</strong>).
                  </p>
                  <p className="text-[11px] text-amber-800/90 mt-1">
                    To keep every line&apos;s individual style, convert them to a Rich Textbox
                    (moves the text to the annotation layer with 1-step Ctrl+Z undo).
                  </p>
                </div>
              </div>
              <div className="pl-6">
                <button
                  type="button"
                  disabled={submitting || converting}
                  onClick={() => void handleConvertRichTextbox()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-amber-400 bg-white text-amber-900 text-xs font-semibold hover:bg-amber-100/70 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {converting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <SquarePen className="w-3.5 h-3.5 text-amber-700" />
                  )}
                  <span>Convert to Rich Textbox (Keep Mixed Styles)</span>
                </button>
              </div>
            </div>
          )}

          {/* Paragraph Textarea */}
          <div className="space-y-1">
            <label
              htmlFor="flat-join-paragraph-textarea"
              className="text-[11px] font-semibold uppercase tracking-wide text-slate-500"
            >
              Paragraph Text
            </label>
            <textarea
              id="flat-join-paragraph-textarea"
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              rows={Math.max(4, Math.min(10, sortedLines.length + 1))}
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs leading-relaxed text-slate-800 focus:outline-none focus:border-blue-500 resize-y font-sans"
            />
          </div>

          {/* Alignment & Line Height Row */}
          <div className="flex flex-wrap items-center gap-4">
            <div className="space-y-1">
              <span className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Alignment
              </span>
              <div className="inline-flex rounded-md border border-slate-300 bg-slate-50 p-0.5">
                {(
                  [
                    { id: 'left' as const, label: 'Left', icon: AlignLeft },
                    { id: 'center' as const, label: 'Center', icon: AlignCenter },
                    { id: 'right' as const, label: 'Right', icon: AlignRight },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  const active = align === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      title={item.label}
                      onClick={() => setAlign(item.id)}
                      className={`inline-flex items-center gap-1 px-2.5 h-7 rounded text-xs font-medium transition-colors cursor-pointer ${
                        active
                          ? 'bg-blue-600 text-white shadow-2xs'
                          : 'text-slate-700 hover:bg-slate-200/70'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="flat-join-line-height"
                className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500"
              >
                Line Height (pt)
              </label>
              <input
                id="flat-join-line-height"
                type="number"
                min={6}
                max={200}
                step={0.5}
                value={lineHeightPt}
                onChange={(e) => setLineHeightPt(e.target.value)}
                className="w-24 h-8 px-2.5 rounded-md border border-slate-300 bg-white text-xs font-mono tabular-nums text-slate-800 focus:outline-none focus:border-blue-500"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="flat-join-max-width"
                className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500"
              >
                Wrap Width (pt)
              </label>
              <input
                id="flat-join-max-width"
                type="number"
                min={48}
                max={4000}
                step={1}
                value={Math.round(maxWidthPt)}
                onChange={(e) => {
                  const v = Number.parseFloat(e.target.value);
                  if (Number.isFinite(v)) setMaxWidthPt(Math.max(48, v));
                }}
                className="w-24 h-8 px-2.5 rounded-md border border-slate-300 bg-white text-xs font-mono tabular-nums text-slate-800 focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {errorMsg}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-5 py-3 bg-slate-50 border-t border-slate-200/80 shrink-0">
          <button
            type="button"
            disabled={submitting || converting}
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-md border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting || converting}
            onClick={() => void handleJoinNative()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md border border-blue-600 bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50"
          >
            {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>Join as Native Flat PDF</span>
          </button>
        </div>
      </div>
    </div>
  );
};
