import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  BookmarkPlus,
  Calendar,
  Check,
  Clock,
  FileText,
  History,
  MapPin,
  PenTool,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { FormChoiceOption, PredefinedStamp, SavedTextEntry } from '../types/pdf';
import {
  getFormAutofillSuggestions,
  recordSavedTextFieldLink,
  removeFormAutofillSuggestion,
} from '../utils/formAutofillHistory';
import {
  findMatchingAddressUnitIndex,
  getAddressUnits,
  getSavedTextDateBadge,
  rankSavedTextForFormField,
  resolveHoveredTokenRange,
  resolveSavedTextEntryValue,
  splitSavedTextTokens,
} from '../utils/savedText';

const POPUP_SIZE_STORAGE_KEY = 'hezpdf.formSavedTextPopupSize.v1';
const DEFAULT_POPUP_WIDTH = 280;
const DEFAULT_POPUP_HEIGHT = 260;
const MIN_POPUP_WIDTH = 210;
const MAX_POPUP_WIDTH = 640;
const MIN_POPUP_HEIGHT = 120;
const MAX_POPUP_HEIGHT = 560;

interface StoredPopupSize {
  width: number;
  height: number;
}

function loadStoredPopupSize(): StoredPopupSize {
  try {
    const raw = localStorage.getItem(POPUP_SIZE_STORAGE_KEY);
    if (!raw) return { width: DEFAULT_POPUP_WIDTH, height: DEFAULT_POPUP_HEIGHT };
    const parsed = JSON.parse(raw) as Partial<StoredPopupSize>;
    const width =
      typeof parsed.width === 'number' && Number.isFinite(parsed.width)
        ? Math.max(MIN_POPUP_WIDTH, Math.min(MAX_POPUP_WIDTH, Math.round(parsed.width)))
        : DEFAULT_POPUP_WIDTH;
    const height =
      typeof parsed.height === 'number' && Number.isFinite(parsed.height)
        ? Math.max(MIN_POPUP_HEIGHT, Math.min(MAX_POPUP_HEIGHT, Math.round(parsed.height)))
        : DEFAULT_POPUP_HEIGHT;
    return { width, height };
  } catch {
    return { width: DEFAULT_POPUP_WIDTH, height: DEFAULT_POPUP_HEIGHT };
  }
}

function saveStoredPopupSize(size: StoredPopupSize): void {
  try {
    localStorage.setItem(POPUP_SIZE_STORAGE_KEY, JSON.stringify(size));
  } catch {
    // ignore storage quota errors
  }
}

export type FormFieldSignatureMode = 'signature' | 'initials' | null;

function normalizeFieldLabelForSignatureCheck(fieldMeta: {
  tooltip?: string;
  fieldName?: string;
  mappingName?: string;
}): string {
  const parts = [fieldMeta.tooltip, fieldMeta.fieldName, fieldMeta.mappingName].filter(
    (v): v is string => typeof v === 'string' && v.trim().length > 0
  );
  if (parts.length === 0) return '';
  return parts
    .join(' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const SIGNATURE_EXCLUSION_RE =
  /\b(?:signature\s+date|date\s+signed|date\s+of\s+signature|sign\s+date|signed\s+date|print(?:ed)?\s+name|name\s+printed)\b/i;
const SIGNED_BY_DATE_RE = /\bsigned\s+by\b.*\bdate\b/i;
const INITIALS_DATE_EXCLUSION_RE =
  /\b(?:initial\s+date|date\s+initial(?:ed|s)?|date\s+of\s+initial(?:s)?)\b/i;
const INITIALS_WORD_RE = /\b(?:initials?|init)(?:\.|\b)/i;
const SIGNATURE_WORD_RE = /\b(?:signature|sign|signed)\b/i;

export function detectFormFieldSignatureMode(fieldMeta: {
  tooltip?: string;
  fieldName?: string;
  mappingName?: string;
}): FormFieldSignatureMode {
  const normalized = normalizeFieldLabelForSignatureCheck(fieldMeta);
  if (!normalized) return null;
  if (SIGNATURE_EXCLUSION_RE.test(normalized) || SIGNED_BY_DATE_RE.test(normalized)) {
    return null;
  }
  if (INITIALS_WORD_RE.test(normalized) && !INITIALS_DATE_EXCLUSION_RE.test(normalized)) {
    return 'initials';
  }
  if (SIGNATURE_WORD_RE.test(normalized)) {
    return 'signature';
  }
  return null;
}

function isInitialsSignatureStamp(sig: PredefinedStamp): boolean {
  const normalized = `${sig.label || ''} ${sig.text || ''}`
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-/\\]+/g, ' ')
    .toLowerCase();
  return INITIALS_WORD_RE.test(normalized);
}

function looksLikeInitialsSavedText(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 8) return false;
  return /^(?:[A-Z]{2,3}|(?:[A-Za-z]\.\s?){2,4})$/.test(trimmed);
}

export interface FormSavedTextPopupHandle {
  handleKeyDown: (e: React.KeyboardEvent<HTMLElement>) => boolean;
}

export interface FormSavedTextPopupProps {
  fieldId: string;
  fieldRectPx: {
    left: number;
    top: number;
    width: number;
    height: number;
  };
  pageWidthPx: number;
  pageHeightPx: number;
  fieldMeta: {
    tooltip?: string;
    fieldName?: string;
    mappingName?: string;
  };
  manualFilterQuery: string;
  savedTextEntries: SavedTextEntry[];
  recentFormValues: string[];
  savedSignatures?: PredefinedStamp[];
  forceSignatureMode?: boolean;
  dropdownOptions?: FormChoiceOption[];
  currentDropdownValue?: string;
  onSelectDropdownOption?: (value: string) => void;
  onStampSignature?: (signature: PredefinedStamp) => void;
  onOpenSignaturesModal?: () => void;
  onInsertText: (text: string, isTokenChunk?: boolean) => void;
  onAddTextToSavedText: (text: string) => void;
  onOpenSavedTextModal: () => void;
  onDismiss: () => void;
}

interface KeyboardNavItem {
  id: string;
  kind:
    | 'dropdown-option'
    | 'autofill-history'
    | 'saved-unit'
    | 'saved-entry'
    | 'recent'
    | 'signature';
  value: string;
  isTokenChunk?: boolean;
  entryId?: string;
  signature?: PredefinedStamp;
}

export const FormSavedTextPopup = forwardRef<FormSavedTextPopupHandle, FormSavedTextPopupProps>(
  (
    {
      fieldId,
      fieldRectPx,
      pageWidthPx,
      pageHeightPx,
      fieldMeta,
      manualFilterQuery,
      savedTextEntries,
      recentFormValues,
      savedSignatures = [],
      forceSignatureMode = false,
      dropdownOptions,
      currentDropdownValue,
      onSelectDropdownOption,
      onStampSignature,
      onOpenSignaturesModal,
      onInsertText,
      onAddTextToSavedText,
      onOpenSavedTextModal,
      onDismiss,
    },
    ref
  ) => {
    const [preferredSize, setPreferredSize] = useState<StoredPopupSize>(() =>
      loadStoredPopupSize()
    );
    const [hoverFullEntryId, setHoverFullEntryId] = useState<string | null>(null);
    const [hoverToken, setHoverToken] = useState<{ entryId: string; tokenIdx: number } | null>(
      null
    );
    const [hoverAddressUnit, setHoverAddressUnit] = useState<{
      entryId: string;
      unitIdx: number;
    } | null>(null);
    const [activeNavIdx, setActiveNavIdx] = useState<number>(-1);
    const [historyVersion, setHistoryVersion] = useState(0);
    const [preferSavedTextMode, setPreferSavedTextMode] = useState<boolean>(false);
    const listScrollRef = useRef<HTMLDivElement | null>(null);
    const navRowRefs = useRef<Map<string, HTMLElement>>(new Map());

    // Reset mode toggle when switching fields
    useEffect(() => {
      setPreferSavedTextMode(false);
    }, [fieldId]);

    // Reset keyboard navigation index when active field, manual filter query, or mode changes
    useEffect(() => {
      setActiveNavIdx(-1);
    }, [fieldId, manualFilterQuery, preferSavedTextMode]);

    const detectedSigMode = useMemo<FormFieldSignatureMode>(
      () =>
        !dropdownOptions || dropdownOptions.length === 0
          ? detectFormFieldSignatureMode(fieldMeta)
          : null,
      [dropdownOptions, fieldMeta]
    );

    const effectiveSigMode: FormFieldSignatureMode = forceSignatureMode
      ? 'signature'
      : preferSavedTextMode
      ? null
      : detectedSigMode;

    const orderedSignatures = useMemo<PredefinedStamp[]>(() => {
      const visible = savedSignatures.filter(
        (s) => s.kind === 'signature-image' && s.visible !== false
      );
      if (effectiveSigMode !== 'initials') return visible;
      const initialsFirst: PredefinedStamp[] = [];
      const rest: PredefinedStamp[] = [];
      for (const sig of visible) {
        if (isInitialsSignatureStamp(sig)) {
          initialsFirst.push(sig);
        } else {
          rest.push(sig);
        }
      }
      return [...initialsFirst, ...rest];
    }, [savedSignatures, effectiveSigMode]);

    const normalizedQuery = manualFilterQuery.trim().toLowerCase();

    const ranked = useMemo(() => {
      void historyVersion;
      return rankSavedTextForFormField(savedTextEntries, fieldMeta);
    }, [savedTextEntries, fieldMeta, historyVersion]);

    const matchesFilterQuery = useCallback(
      (text: string): boolean => {
        if (!normalizedQuery) return true;
        return text.toLowerCase().includes(normalizedQuery);
      },
      [normalizedQuery]
    );

    const filteredSuggested = useMemo(
      () =>
        ranked.suggested.filter((entry) =>
          matchesFilterQuery(resolveSavedTextEntryValue(entry))
        ),
      [ranked.suggested, matchesFilterQuery]
    );

    const filteredOthers = useMemo(
      () =>
        ranked.others.filter((entry) =>
          matchesFilterQuery(resolveSavedTextEntryValue(entry))
        ),
      [ranked.others, matchesFilterQuery]
    );

    const resolvedSavedValuesLowerSet = useMemo(() => {
      const set = new Set<string>();
      for (const entry of savedTextEntries) {
        if (!entry.visible) continue;
        const val = resolveSavedTextEntryValue(entry).trim().toLowerCase();
        if (val) set.add(val);
      }
      return set;
    }, [savedTextEntries]);

    const dropdownValuesLowerSet = useMemo(() => {
      const set = new Set<string>();
      if (!dropdownOptions) return set;
      for (const opt of dropdownOptions) {
        const lbl = (opt.label || '').trim().toLowerCase();
        const exp = (opt.exportValue || '').trim().toLowerCase();
        if (lbl) set.add(lbl);
        if (exp) set.add(exp);
      }
      return set;
    }, [dropdownOptions]);

    const autofillSuggestions = useMemo(() => {
      void historyVersion;
      const raw = getFormAutofillSuggestions(fieldMeta, manualFilterQuery, 8);
      const seen = new Set<string>();
      const out: string[] = [];
      for (const item of raw) {
        const trimmed = item.trim();
        if (!trimmed) continue;
        const lower = trimmed.toLowerCase();
        if (seen.has(lower)) continue;
        if (dropdownValuesLowerSet.has(lower) || resolvedSavedValuesLowerSet.has(lower)) {
          continue;
        }
        seen.add(lower);
        out.push(trimmed);
      }
      return out;
    }, [
      fieldMeta,
      manualFilterQuery,
      dropdownValuesLowerSet,
      resolvedSavedValuesLowerSet,
      historyVersion,
    ]);

    const autofillSuggestionsLowerSet = useMemo(
      () => new Set(autofillSuggestions.map((s) => s.toLowerCase())),
      [autofillSuggestions]
    );

    const filteredRecents = useMemo(() => {
      const out: string[] = [];
      const seen = new Set<string>();
      for (const item of recentFormValues) {
        const trimmed = item.trim();
        if (!trimmed) continue;
        const lower = trimmed.toLowerCase();
        if (
          seen.has(lower) ||
          resolvedSavedValuesLowerSet.has(lower) ||
          autofillSuggestionsLowerSet.has(lower)
        ) {
          continue;
        }
        if (!matchesFilterQuery(trimmed)) continue;
        seen.add(lower);
        out.push(trimmed);
      }
      return out;
    }, [
      recentFormValues,
      resolvedSavedValuesLowerSet,
      autofillSuggestionsLowerSet,
      matchesFilterQuery,
    ]);

    const filteredDropdownOptions = useMemo(() => {
      if (!dropdownOptions || dropdownOptions.length === 0) return [];
      if (!normalizedQuery) return dropdownOptions;
      return dropdownOptions.filter((opt) => {
        const label = opt.label || '';
        const exp = opt.exportValue || '';
        return (
          label.toLowerCase().includes(normalizedQuery) ||
          exp.toLowerCase().includes(normalizedQuery)
        );
      });
    }, [dropdownOptions, normalizedQuery]);

    const initialsMatchedSavedEntries = useMemo<SavedTextEntry[]>(() => {
      if (effectiveSigMode !== 'initials') return [];
      const seen = new Set<string>();
      const out: SavedTextEntry[] = [];
      for (const entry of filteredSuggested) {
        seen.add(entry.id);
        out.push(entry);
      }
      for (const entry of filteredOthers) {
        if (seen.has(entry.id) || entry.kind !== 'text') continue;
        const resolved = resolveSavedTextEntryValue(entry);
        if (looksLikeInitialsSavedText(resolved)) {
          seen.add(entry.id);
          out.push(entry);
        }
      }
      return out;
    }, [effectiveSigMode, filteredSuggested, filteredOthers]);

    const trimmedQuery = manualFilterQuery.trim();
    const canSaveQueryInFooter =
      trimmedQuery.length >= 2 &&
      !resolvedSavedValuesLowerSet.has(trimmedQuery.toLowerCase());

    const navItems = useMemo<KeyboardNavItem[]>(() => {
      const items: KeyboardNavItem[] = [];
      if (effectiveSigMode === 'signature') {
        for (const sig of orderedSignatures) {
          items.push({
            id: `sig-${sig.id}`,
            kind: 'signature',
            value: sig.label || sig.text || 'Signature',
            signature: sig,
          });
        }
        return items;
      }

      if (effectiveSigMode === 'initials') {
        for (let i = 0; i < autofillSuggestions.length; i++) {
          items.push({
            id: `af-${i}`,
            kind: 'autofill-history',
            value: autofillSuggestions[i],
            isTokenChunk: false,
          });
        }
        for (const entry of initialsMatchedSavedEntries) {
          items.push({
            id: `sug-${entry.id}`,
            kind: 'saved-entry',
            value: resolveSavedTextEntryValue(entry),
            isTokenChunk: false,
            entryId: entry.id,
          });
        }
        for (const sig of orderedSignatures) {
          items.push({
            id: `sig-${sig.id}`,
            kind: 'signature',
            value: sig.label || sig.text || 'Signature',
            signature: sig,
          });
        }
        return items;
      }

      for (let i = 0; i < filteredDropdownOptions.length; i++) {
        const opt = filteredDropdownOptions[i];
        items.push({
          id: `dd-${i}`,
          kind: 'dropdown-option',
          value: opt.exportValue ?? opt.label,
        });
      }
      for (let i = 0; i < autofillSuggestions.length; i++) {
        items.push({
          id: `af-${i}`,
          kind: 'autofill-history',
          value: autofillSuggestions[i],
          isTokenChunk: false,
        });
      }
      for (const entry of filteredSuggested) {
        if (entry.kind === 'address' && ranked.matchedAddressUnitHint) {
          const matchedUnitIdx = findMatchingAddressUnitIndex(
            entry,
            ranked.matchedAddressUnitHint
          );
          const units = getAddressUnits(entry);
          if (matchedUnitIdx !== null && units[matchedUnitIdx]) {
            items.push({
              id: `sug-unit-${entry.id}-${matchedUnitIdx}`,
              kind: 'saved-unit',
              value: units[matchedUnitIdx].partial,
              isTokenChunk: true,
              entryId: entry.id,
            });
          }
        }
        items.push({
          id: `sug-${entry.id}`,
          kind: 'saved-entry',
          value: resolveSavedTextEntryValue(entry),
          isTokenChunk: false,
          entryId: entry.id,
        });
      }
      for (const entry of filteredOthers) {
        items.push({
          id: `oth-${entry.id}`,
          kind: 'saved-entry',
          value: resolveSavedTextEntryValue(entry),
          isTokenChunk: false,
          entryId: entry.id,
        });
      }
      for (let i = 0; i < filteredRecents.length; i++) {
        items.push({
          id: `rec-${i}`,
          kind: 'recent',
          value: filteredRecents[i],
          isTokenChunk: false,
        });
      }
      return items;
    }, [
      effectiveSigMode,
      orderedSignatures,
      initialsMatchedSavedEntries,
      filteredDropdownOptions,
      autofillSuggestions,
      filteredSuggested,
      filteredOthers,
      filteredRecents,
      ranked.matchedAddressUnitHint,
    ]);

    useEffect(() => {
      setActiveNavIdx((prev) => (prev >= navItems.length ? navItems.length - 1 : prev));
    }, [navItems.length]);

    useEffect(() => {
      if (activeNavIdx < 0 || activeNavIdx >= navItems.length) return;
      const item = navItems[activeNavIdx];
      const el = item ? navRowRefs.current.get(item.id) : null;
      if (el) {
        el.scrollIntoView({ block: 'nearest' });
      }
    }, [activeNavIdx, navItems]);

    useImperativeHandle(
      ref,
      () => ({
        handleKeyDown: (e: React.KeyboardEvent<HTMLElement>): boolean => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onDismiss();
            return true;
          }
          if (e.key === 'ArrowDown') {
            if (navItems.length === 0) return false;
            e.preventDefault();
            e.stopPropagation();
            setActiveNavIdx((prev) => (prev + 1) % navItems.length);
            return true;
          }
          if (e.key === 'ArrowUp') {
            if (navItems.length === 0) return false;
            e.preventDefault();
            e.stopPropagation();
            setActiveNavIdx((prev) => (prev <= 0 ? navItems.length - 1 : prev - 1));
            return true;
          }
          if ((e.key === 'Enter' || (!forceSignatureMode && e.key === 'Tab')) && !e.shiftKey) {
            const targetIdx =
              activeNavIdx >= 0 && activeNavIdx < navItems.length
                ? activeNavIdx
                : forceSignatureMode && e.key === 'Enter' && navItems.length > 0
                ? 0
                : -1;
            if (targetIdx >= 0 && targetIdx < navItems.length) {
              e.preventDefault();
              e.stopPropagation();
              const target = navItems[targetIdx];
              if (target.kind === 'signature' && target.signature) {
                onStampSignature?.(target.signature);
              } else if (target.kind === 'dropdown-option') {
                onSelectDropdownOption?.(target.value);
              } else {
                if (
                  target.entryId &&
                  (target.kind === 'saved-unit' || target.kind === 'saved-entry')
                ) {
                  recordSavedTextFieldLink(fieldMeta, target.entryId);
                }
                onInsertText(target.value, target.isTokenChunk);
              }
              return true;
            }
          }
          // In Signature / Initials mode on text fields, typing any printable key (or Backspace/Delete)
          // dismisses the popup while letting the keystroke flow normally into the input field.
          if (
            !forceSignatureMode &&
            (effectiveSigMode === 'signature' || effectiveSigMode === 'initials') &&
            !e.ctrlKey &&
            !e.metaKey &&
            !e.altKey &&
            (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete')
          ) {
            onDismiss();
            return false;
          }
          return false;
        },
      }),
      [
        activeNavIdx,
        effectiveSigMode,
        fieldMeta,
        forceSignatureMode,
        navItems,
        onDismiss,
        onInsertText,
        onSelectDropdownOption,
        onStampSignature,
      ]
    );

    // PDF Page Clamping ONLY (No Viewport Clamping)
    const fieldBottomPx = fieldRectPx.top + fieldRectPx.height;
    const fieldTopPx = fieldRectPx.top;
    const maxAllowedWidth = Math.max(140, pageWidthPx - 16);
    const renderedWidth = Math.min(preferredSize.width, maxAllowedWidth);

    const unclampedLeft = fieldRectPx.left;
    const clampedLeft = Math.max(
      8,
      Math.min(unclampedLeft, Math.max(8, pageWidthPx - renderedWidth - 8))
    );

    const spaceBelow = pageHeightPx - fieldBottomPx - 8;
    const spaceAbove = fieldTopPx - 8;
    const flipAbove = spaceBelow < 105 && spaceAbove > spaceBelow;
    const availableVertical = Math.max(76, flipAbove ? spaceAbove : spaceBelow);
    const renderedMaxHeight = Math.min(preferredSize.height, availableVertical);

    const handleResizePointerDown = useCallback(
      (
        e: React.PointerEvent<HTMLDivElement>,
        mode: 'right' | 'bottom' | 'corner'
      ) => {
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const startY = e.clientY;
        const startWidth = preferredSize.width;
        const startHeight = preferredSize.height;

        const onPointerMove = (moveEvent: PointerEvent) => {
          const dx = moveEvent.clientX - startX;
          const dy = flipAbove ? startY - moveEvent.clientY : moveEvent.clientY - startY;
          const nextWidth =
            mode === 'right' || mode === 'corner'
              ? Math.max(MIN_POPUP_WIDTH, Math.min(MAX_POPUP_WIDTH, Math.round(startWidth + dx)))
              : startWidth;
          const nextHeight =
            mode === 'bottom' || mode === 'corner'
              ? Math.max(
                  MIN_POPUP_HEIGHT,
                  Math.min(MAX_POPUP_HEIGHT, Math.round(startHeight + dy))
                )
              : startHeight;
          const nextSize = { width: nextWidth, height: nextHeight };
          setPreferredSize(nextSize);
          saveStoredPopupSize(nextSize);
        };

        const onPointerUp = () => {
          window.removeEventListener('pointermove', onPointerMove);
          window.removeEventListener('pointerup', onPointerUp);
        };

        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', onPointerUp);
      },
      [flipAbove, preferredSize.height, preferredSize.width]
    );

    const handleDoubleClickResetSize = useCallback((e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const def = { width: DEFAULT_POPUP_WIDTH, height: DEFAULT_POPUP_HEIGHT };
      setPreferredSize(def);
      saveStoredPopupSize(def);
    }, []);

    const renderSavedTextEntryRow = (
      entry: SavedTextEntry,
      navIdPrefix: string,
      isSuggested: boolean
    ) => {
      const resolved = resolveSavedTextEntryValue(entry);
      const addrUnits = entry.kind === 'address' ? getAddressUnits(entry) : [];
      const matchedAddrIdx =
        isSuggested && entry.kind === 'address' && ranked.matchedAddressUnitHint
          ? findMatchingAddressUnitIndex(entry, ranked.matchedAddressUnitHint)
          : null;
      const promotedAddrUnit =
        matchedAddrIdx !== null && addrUnits[matchedAddrIdx] ? addrUnits[matchedAddrIdx] : null;

      const tokens =
        entry.kind !== 'address' && entry.allowSplitting
          ? splitSavedTextTokens(resolved)
          : [];
      const hoverRange =
        entry.kind !== 'address' &&
        entry.allowSplitting &&
        hoverToken?.entryId === entry.id
          ? resolveHoveredTokenRange(tokens, hoverToken.tokenIdx)
          : null;

      const rowNavId = `${navIdPrefix}-${entry.id}`;
      const isKeyboardFocusedRow =
        activeNavIdx >= 0 && navItems[activeNavIdx]?.id === rowNavId;
      const isFullHovered = hoverFullEntryId === entry.id || isKeyboardFocusedRow;

      const dateBadge = entry.kind === 'date' ? getSavedTextDateBadge(entry) : null;

      const promotedUnitNavId =
        matchedAddrIdx !== null ? `sug-unit-${entry.id}-${matchedAddrIdx}` : null;
      const isPromotedUnitKeyboardFocused =
        promotedUnitNavId !== null &&
        activeNavIdx >= 0 &&
        navItems[activeNavIdx]?.id === promotedUnitNavId;

      return (
        <div key={`${navIdPrefix}-${entry.id}`} className="flex flex-col">
          {/* If an address unit specifically matches the field's semantic hint (e.g. City, State, Zip, Street), promote that exact pill at the top of the entry */}
          {promotedAddrUnit && matchedAddrIdx !== null && (
            <div
              ref={(el) => {
                if (promotedUnitNavId) {
                  if (el) navRowRefs.current.set(promotedUnitNavId, el);
                  else navRowRefs.current.delete(promotedUnitNavId);
                }
              }}
              className={`flex items-center justify-between gap-1.5 px-2.5 py-1 bg-indigo-50/90 border-b border-indigo-100 text-[11px] ${
                isPromotedUnitKeyboardFocused ? 'ring-1 ring-inset ring-blue-500 bg-blue-100/90' : ''
              }`}
            >
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-indigo-700 shrink-0">
                <MapPin className="w-2.5 h-2.5" />
                {ranked.matchedAddressUnitHint}
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  recordSavedTextFieldLink(fieldMeta, entry.id);
                  onInsertText(promotedAddrUnit.partial, true);
                }}
                title={`Insert matched ${ranked.matchedAddressUnitHint}: "${promotedAddrUnit.partial}"`}
                className="px-1.5 py-0.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-[11px] shadow-2xs transition-colors truncate max-w-[180px]"
              >
                {promotedAddrUnit.partial}
              </button>
            </div>
          )}

          <div
            ref={(el) => {
              if (el) navRowRefs.current.set(rowNavId, el);
              else navRowRefs.current.delete(rowNavId);
            }}
            className={`flex items-stretch text-xs transition-colors ${
              isFullHovered ? 'bg-blue-100/90 text-blue-950' : 'bg-white text-slate-800'
            }`}
          >
            {/* Left selection gutter: clicking inserts the full resolved entry */}
            <button
              type="button"
              title="Insert entire entry"
              onMouseEnter={() => {
                setHoverFullEntryId(entry.id);
                setHoverToken(null);
                setHoverAddressUnit(null);
              }}
              onMouseLeave={() => {
                setHoverFullEntryId((prev) => (prev === entry.id ? null : prev));
              }}
              onClick={(e) => {
                e.stopPropagation();
                recordSavedTextFieldLink(fieldMeta, entry.id);
                onInsertText(resolved, false);
              }}
              className={`w-6 shrink-0 border-r flex items-center justify-center transition-colors ${
                isFullHovered
                  ? 'border-blue-200 bg-blue-200/80 text-blue-900'
                  : 'border-slate-200 bg-slate-50 text-slate-400 hover:bg-blue-200/70 hover:text-blue-800'
              }`}
            >
              <Check className={`w-3 h-3 ${isFullHovered ? 'opacity-100' : 'opacity-45'}`} />
            </button>

            {/* Entry body */}
            {!entry.allowSplitting ? (
              <button
                type="button"
                onMouseEnter={() => {
                  setHoverFullEntryId(entry.id);
                  setHoverToken(null);
                  setHoverAddressUnit(null);
                }}
                onMouseLeave={() => {
                  setHoverFullEntryId((prev) => (prev === entry.id ? null : prev));
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  recordSavedTextFieldLink(fieldMeta, entry.id);
                  onInsertText(resolved, false);
                }}
                className="flex-1 min-w-0 px-2 py-1.5 text-left whitespace-pre-wrap break-words leading-snug flex items-center justify-between gap-1.5"
              >
                <span className="truncate">{resolved}</span>
                {dateBadge && (
                  <span className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[9px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                    <Calendar className="w-2.5 h-2.5" />
                    {dateBadge}
                  </span>
                )}
              </button>
            ) : entry.kind === 'address' ? (
              <div
                onMouseEnter={(e) => {
                  if (e.target === e.currentTarget) {
                    setHoverFullEntryId(entry.id);
                    setHoverAddressUnit(null);
                  }
                }}
                onMouseMove={(e) => {
                  if (e.target === e.currentTarget) {
                    if (hoverFullEntryId !== entry.id) setHoverFullEntryId(entry.id);
                    if (hoverAddressUnit) setHoverAddressUnit(null);
                  }
                }}
                onMouseLeave={() => {
                  setHoverFullEntryId((prev) => (prev === entry.id ? null : prev));
                  setHoverAddressUnit((prev) => (prev?.entryId === entry.id ? null : prev));
                }}
                onClick={(e) => {
                  if (e.target !== e.currentTarget) return;
                  recordSavedTextFieldLink(fieldMeta, entry.id);
                  onInsertText(resolved, false);
                }}
                className="flex-1 min-w-0 px-2 py-1.5 text-left whitespace-pre-wrap break-words leading-snug cursor-pointer"
              >
                <span data-inline-content="true">
                  {addrUnits.map((au, uIdx) => {
                    const isUnitHovered =
                      hoverAddressUnit?.entryId === entry.id &&
                      hoverAddressUnit.unitIdx === uIdx;
                    const isPromotedMatch = matchedAddrIdx === uIdx;
                    return (
                      <React.Fragment key={`${entry.id}-addr-${uIdx}`}>
                        {uIdx > 0 && ' '}
                        <span
                          onMouseEnter={() => {
                            setHoverFullEntryId(null);
                            setHoverAddressUnit({ entryId: entry.id, unitIdx: uIdx });
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            recordSavedTextFieldLink(fieldMeta, entry.id);
                            onInsertText(au.partial, true);
                          }}
                          title={`Insert address unit: "${au.partial}"`}
                          className={`rounded-[2px] px-0.5 -mx-0.5 transition-colors cursor-pointer ${
                            isUnitHovered
                              ? 'bg-blue-600 text-white'
                              : isPromotedMatch && !isFullHovered
                              ? 'bg-indigo-100 text-indigo-950 font-semibold underline decoration-indigo-400'
                              : ''
                          }`}
                        >
                          {au.raw}
                        </span>
                      </React.Fragment>
                    );
                  })}
                </span>
              </div>
            ) : (
              <div
                onMouseEnter={(e) => {
                  if (e.target === e.currentTarget) {
                    setHoverFullEntryId(entry.id);
                    setHoverToken(null);
                  }
                }}
                onMouseMove={(e) => {
                  if (e.target === e.currentTarget) {
                    if (hoverFullEntryId !== entry.id) setHoverFullEntryId(entry.id);
                    if (hoverToken) setHoverToken(null);
                  }
                }}
                onMouseLeave={() => {
                  setHoverFullEntryId((prev) => (prev === entry.id ? null : prev));
                  setHoverToken((prev) => (prev?.entryId === entry.id ? null : prev));
                }}
                onClick={(e) => {
                  if (e.target !== e.currentTarget) return;
                  recordSavedTextFieldLink(fieldMeta, entry.id);
                  onInsertText(resolved, false);
                }}
                className="flex-1 min-w-0 px-2 py-1.5 text-left whitespace-pre-wrap break-words leading-snug cursor-pointer flex items-center justify-between gap-1.5"
              >
                <span data-inline-content="true" className="min-w-0 break-words">
                  {tokens.map((tok, tIdx) => {
                    const inHoverRange =
                      hoverRange !== null &&
                      tIdx >= hoverRange.startIdx &&
                      tIdx <= hoverRange.endIdx;
                    return (
                      <span
                        key={`${entry.id}-tok-${tIdx}`}
                        onMouseEnter={() => {
                          setHoverFullEntryId(null);
                          setHoverToken({ entryId: entry.id, tokenIdx: tIdx });
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          const resolvedChunk = resolveHoveredTokenRange(tokens, tIdx);
                          if (!resolvedChunk) return;
                          recordSavedTextFieldLink(fieldMeta, entry.id);
                          onInsertText(resolvedChunk.text, true);
                        }}
                        className={`rounded-[2px] transition-colors cursor-pointer ${
                          !isFullHovered && inHoverRange ? 'bg-blue-600 text-white' : ''
                        }`}
                      >
                        {tok.value}
                      </span>
                    );
                  })}
                </span>
                {dateBadge && (
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      recordSavedTextFieldLink(fieldMeta, entry.id);
                      onInsertText(resolved, false);
                    }}
                    className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[9px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100"
                  >
                    <Calendar className="w-2.5 h-2.5" />
                    {dateBadge}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      );
    };

    return (
      <div
        data-form-saved-text-popup="true"
        onMouseDown={(e) => {
          // Root Focus Preservation: prevent mouseDown from blurring the active form field
          e.preventDefault();
          e.stopPropagation();
        }}
        onPointerDown={(e) => {
          e.stopPropagation();
        }}
        onClick={(e) => {
          e.stopPropagation();
        }}
        onWheel={(e) => {
          e.stopPropagation();
        }}
        style={{
          position: 'absolute',
          left: `${clampedLeft}px`,
          ...(flipAbove
            ? { bottom: `${Math.max(4, pageHeightPx - fieldTopPx + 3)}px` }
            : { top: `${fieldBottomPx + 3}px` }),
          width: `${renderedWidth}px`,
          maxHeight: `${renderedMaxHeight}px`,
          zIndex: 60,
        }}
        className="flex flex-col rounded-lg border border-slate-300 bg-white shadow-xl overflow-hidden select-none text-slate-800"
      >
        {/* Scrollable Body (overscrollBehavior: 'auto' so scrolling past end chains to PDF page scroll) */}
        <div
          ref={listScrollRef}
          style={{ overscrollBehavior: 'auto' }}
          className="flex-1 min-h-0 overflow-y-auto divide-y divide-slate-100"
        >
          {effectiveSigMode === 'signature' || effectiveSigMode === 'initials' ? (
            <>
              {/* Initials Mode: show matching autofill / saved-text entries at top ONLY if any match */}
              {effectiveSigMode === 'initials' && autofillSuggestions.length > 0 && (
                <div className="divide-y divide-slate-100">
                  <div className="px-2.5 py-1 bg-slate-100/80 text-[10px] font-semibold uppercase tracking-wider text-slate-600 flex items-center gap-1">
                    <History className="w-3 h-3 shrink-0" />
                    <span>Previously Typed</span>
                  </div>
                  {autofillSuggestions.map((val, idx) => {
                    const navId = `af-${idx}`;
                    const isKeyFocused =
                      activeNavIdx >= 0 && navItems[activeNavIdx]?.id === navId;
                    return (
                      <div
                        key={`af-${idx}-${val}`}
                        ref={(el) => {
                          if (el) navRowRefs.current.set(navId, el);
                          else navRowRefs.current.delete(navId);
                        }}
                        className={`group flex items-center justify-between gap-1 px-2 py-1 text-xs transition-colors ${
                          isKeyFocused ? 'bg-blue-100 text-blue-950' : 'bg-white hover:bg-slate-50'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onInsertText(val, false);
                          }}
                          title={`Insert previously typed value: "${val}"`}
                          className="flex-1 min-w-0 text-left truncate py-0.5 text-slate-700 hover:text-blue-700"
                        >
                          {val}
                        </button>
                        <button
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                          }}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            removeFormAutofillSuggestion(fieldMeta, val);
                            setHistoryVersion((v) => v + 1);
                          }}
                          title={`Remove "${val}" from Previously Typed`}
                          aria-label={`Remove ${val}`}
                          className="shrink-0 opacity-0 group-hover:opacity-100 focus:opacity-100 p-0.5 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-all"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {effectiveSigMode === 'initials' && initialsMatchedSavedEntries.length > 0 && (
                <div className="divide-y divide-slate-100">
                  <div className="px-2.5 py-1 bg-indigo-50/80 text-[10px] font-semibold uppercase tracking-wider text-indigo-700 flex items-center gap-1">
                    <Sparkles className="w-3 h-3 shrink-0" />
                    <span>Suggested for Field</span>
                  </div>
                  {initialsMatchedSavedEntries.map((entry) =>
                    renderSavedTextEntryRow(entry, 'sug', true)
                  )}
                </div>
              )}

              {/* Signatures List */}
              <div className="divide-y divide-slate-100">
                <div className="px-2.5 py-1 bg-blue-50/80 text-[10px] font-semibold uppercase tracking-wider text-blue-700 flex items-center justify-between gap-1.5">
                  <span className="inline-flex items-center gap-1">
                    <PenTool className="w-3 h-3 shrink-0" />
                    <span>
                      {effectiveSigMode === 'initials' ? 'Initials & Signatures' : 'Saved Signatures'}
                    </span>
                  </span>
                  {orderedSignatures.length > 0 && (
                    <span className="text-[9px] font-normal text-blue-500">
                      {orderedSignatures.length}
                    </span>
                  )}
                </div>

                {orderedSignatures.length === 0 ? (
                  <div className="px-3 py-3 text-center space-y-1.5">
                    <p className="text-[11px] text-slate-500">
                      No saved signatures yet.
                    </p>
                    {onOpenSignaturesModal && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenSignaturesModal();
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium bg-blue-600 text-white hover:bg-blue-700 transition-colors"
                      >
                        <PenTool className="w-3 h-3" />
                        <span>Add Signature</span>
                      </button>
                    )}
                  </div>
                ) : (
                  orderedSignatures.map((sig) => {
                    const navId = `sig-${sig.id}`;
                    const isKeyFocused =
                      activeNavIdx >= 0 && navItems[activeNavIdx]?.id === navId;
                    const isInitSig =
                      effectiveSigMode === 'initials' && isInitialsSignatureStamp(sig);
                    return (
                      <button
                        key={sig.id}
                        ref={(el) => {
                          if (el) navRowRefs.current.set(navId, el);
                          else navRowRefs.current.delete(navId);
                        }}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onStampSignature?.(sig);
                        }}
                        title={`Stamp "${sig.label || 'Signature'}" onto this field`}
                        className={`w-full px-2.5 py-2 text-left flex items-center gap-2.5 transition-colors ${
                          isKeyFocused
                            ? 'bg-blue-100/90 text-blue-950'
                            : 'bg-white hover:bg-blue-50/75 text-slate-800'
                        }`}
                      >
                        <div
                          data-pdf-paper="true"
                          className="w-24 h-10 shrink-0 rounded border border-slate-200/90 bg-white px-1.5 py-1 flex items-center justify-center overflow-hidden"
                        >
                          {sig.imageDataUrl ? (
                            <img
                              data-pdf-paper="true"
                              src={sig.imageDataUrl}
                              alt={sig.label || 'Signature'}
                              draggable={false}
                              className="max-w-full max-h-full object-contain pointer-events-none"
                            />
                          ) : (
                            <span className="text-[11px] font-medium italic text-slate-600 truncate">
                              {sig.text || sig.label || 'Signature'}
                            </span>
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="text-xs font-medium text-slate-800 truncate">
                            {sig.label || sig.text || 'Signature'}
                          </div>
                          {isInitSig && (
                            <div className="text-[10px] font-medium text-blue-600">
                              Initials match
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </>
          ) : (
            <>
              {/* 1. Unified Editable Dropdown Options Section (when dropdownOptions are provided) */}
              {dropdownOptions && dropdownOptions.length > 0 && (
                <div className="divide-y divide-slate-100">
                  <div className="px-2.5 py-1 bg-slate-100/90 text-[10px] font-semibold uppercase tracking-wider text-slate-600 flex items-center justify-between">
                    <span>Form Options</span>
                    <span className="text-[9px] font-normal text-slate-400">
                      {filteredDropdownOptions.length} choice{filteredDropdownOptions.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  {filteredDropdownOptions.length === 0 ? (
                    <div className="px-2.5 py-2 text-[11px] text-slate-400 italic">
                      No form options match &ldquo;{manualFilterQuery}&rdquo;
                    </div>
                  ) : (
                    filteredDropdownOptions.map((opt, idx) => {
                      const optVal = opt.exportValue ?? opt.label;
                      const isSelectedOpt =
                        currentDropdownValue === optVal || currentDropdownValue === opt.label;
                      const navId = `dd-${idx}`;
                      const isKeyFocused =
                        activeNavIdx >= 0 && navItems[activeNavIdx]?.id === navId;
                      return (
                        <button
                          key={`dd-opt-${idx}`}
                          ref={(el) => {
                            if (el) navRowRefs.current.set(navId, el);
                            else navRowRefs.current.delete(navId);
                          }}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectDropdownOption?.(optVal);
                          }}
                          className={`w-full px-2.5 py-1.5 text-xs text-left flex items-center justify-between gap-2 transition-colors ${
                            isKeyFocused
                              ? 'bg-blue-100 text-blue-950 font-medium'
                              : isSelectedOpt
                              ? 'bg-blue-50/80 text-blue-700 font-semibold'
                              : 'bg-white text-slate-800 hover:bg-slate-100'
                          }`}
                        >
                          <span className="truncate">{opt.label}</span>
                          {isSelectedOpt && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
                        </button>
                      );
                    })
                  )}
                  <div className="h-1 bg-slate-200/80 border-t border-b border-slate-300/70" />
                </div>
              )}

              {/* 1.5 Cross-PDF "Previously Typed" Section */}
              {autofillSuggestions.length > 0 && (
                <div className="divide-y divide-slate-100">
                  <div className="px-2.5 py-1 bg-slate-100/80 text-[10px] font-semibold uppercase tracking-wider text-slate-600 flex items-center gap-1">
                    <History className="w-3 h-3 shrink-0" />
                    <span>Previously Typed</span>
                  </div>
                  {autofillSuggestions.map((val, idx) => {
                    const navId = `af-${idx}`;
                    const isKeyFocused =
                      activeNavIdx >= 0 && navItems[activeNavIdx]?.id === navId;
                    return (
                      <div
                        key={`af-${idx}-${val}`}
                        ref={(el) => {
                          if (el) navRowRefs.current.set(navId, el);
                          else navRowRefs.current.delete(navId);
                        }}
                        className={`group flex items-center justify-between gap-1 px-2 py-1 text-xs transition-colors ${
                          isKeyFocused ? 'bg-blue-100 text-blue-950' : 'bg-white hover:bg-slate-50'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onInsertText(val, false);
                          }}
                          title={`Insert previously typed value: "${val}"`}
                          className="flex-1 min-w-0 text-left truncate py-0.5 text-slate-700 hover:text-blue-700"
                        >
                          {val}
                        </button>
                        <button
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                          }}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            removeFormAutofillSuggestion(fieldMeta, val);
                            setHistoryVersion((v) => v + 1);
                          }}
                          title={`Remove "${val}" from Previously Typed`}
                          aria-label={`Remove ${val}`}
                          className="shrink-0 opacity-0 group-hover:opacity-100 focus:opacity-100 p-0.5 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-all"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* 2. Suggested Saved Text Section */}
              {filteredSuggested.length > 0 && (
                <div className="divide-y divide-slate-100">
                  <div className="px-2.5 py-1 bg-indigo-50/80 text-[10px] font-semibold uppercase tracking-wider text-indigo-700 flex items-center gap-1">
                    <Sparkles className="w-3 h-3 shrink-0" />
                    <span>Suggested for Field</span>
                  </div>
                  {filteredSuggested.map((entry) => renderSavedTextEntryRow(entry, 'sug', true))}
                </div>
              )}

              {/* 3. Saved Text Section */}
              <div className="divide-y divide-slate-100">
                <div className="px-2.5 py-1 bg-slate-100 text-[10px] font-semibold uppercase tracking-wider text-slate-500 flex items-center justify-between">
                  <span>{filteredSuggested.length > 0 ? 'Other Saved Text' : 'Saved Text'}</span>
                  {manualFilterQuery.trim() && (
                    <span className="text-[9px] font-normal text-blue-600 truncate max-w-[130px]">
                      Filter: &ldquo;{manualFilterQuery.trim()}&rdquo;
                    </span>
                  )}
                </div>

                {filteredOthers.length > 0 ? (
                  filteredOthers.map((entry) => renderSavedTextEntryRow(entry, 'oth', false))
                ) : filteredSuggested.length === 0 ? (
                  <div className="px-2.5 py-2.5 text-center text-xs">
                    <p className="text-[11px] text-slate-400">
                      No saved text entries. Click &ldquo;Edit list&rdquo; below to add entries.
                    </p>
                  </div>
                ) : null}
              </div>

              {/* 4. Session "Recent" Section at the Bottom */}
              {filteredRecents.length > 0 && (
                <div className="divide-y divide-slate-100">
                  <div className="px-2.5 py-1 bg-slate-100 text-[10px] font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                    <Clock className="w-3 h-3 shrink-0" />
                    <span>Recent (This Session)</span>
                  </div>
                  {filteredRecents.map((recentVal, idx) => {
                    const navId = `rec-${idx}`;
                    const isKeyFocused =
                      activeNavIdx >= 0 && navItems[activeNavIdx]?.id === navId;
                    return (
                      <div
                        key={`recent-${idx}-${recentVal}`}
                        ref={(el) => {
                          if (el) navRowRefs.current.set(navId, el);
                          else navRowRefs.current.delete(navId);
                        }}
                        className={`flex items-center justify-between gap-1 px-2 py-1 text-xs transition-colors ${
                          isKeyFocused ? 'bg-blue-100 text-blue-950' : 'bg-white hover:bg-slate-50'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onInsertText(recentVal, false);
                          }}
                          title={`Insert recent value: "${recentVal}"`}
                          className="flex-1 min-w-0 text-left truncate py-0.5 text-slate-700 hover:text-blue-700"
                        >
                          {recentVal}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onAddTextToSavedText(recentVal);
                          }}
                          title={`Save "${recentVal}" to Saved Text`}
                          className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200/80 transition-colors"
                        >
                          <BookmarkPlus className="w-3 h-3" />
                          <span>+ Save</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer: Mode Switch / Edit list + Quiet Quick-Save + Hint */}
        <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-2 py-1 flex items-center justify-between gap-2">
          {effectiveSigMode === 'signature' || effectiveSigMode === 'initials' ? (
            <>
              <div className="flex items-center gap-1 min-w-0">
                {forceSignatureMode ? (
                  onOpenSignaturesModal && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenSignaturesModal();
                      }}
                      className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium text-slate-600 hover:text-blue-700 hover:bg-blue-50 transition-colors"
                    >
                      <PenTool className="w-3 h-3 shrink-0" />
                      <span>Manage signatures</span>
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPreferSavedTextMode(true);
                    }}
                    className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium text-slate-500 hover:text-blue-700 hover:bg-blue-50 transition-colors"
                  >
                    <FileText className="w-3 h-3 shrink-0" />
                    <span>Switch to saved text</span>
                  </button>
                )}
              </div>
              <span className="text-[10px] text-slate-400 truncate">
                {forceSignatureMode ? 'Click or Enter to sign • Esc' : 'Type to enter text • Esc'}
              </span>
            </>
          ) : (
            <>
              <div className="flex items-center gap-1 min-w-0">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenSavedTextModal();
                  }}
                  className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium text-slate-700 hover:text-blue-700 hover:bg-blue-50 transition-colors"
                >
                  <SlidersHorizontal className="w-3 h-3 shrink-0" />
                  <span>Edit list</span>
                </button>
                {detectedSigMode !== null && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPreferSavedTextMode(false);
                    }}
                    className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium text-blue-600 hover:text-blue-800 hover:bg-blue-50 transition-colors"
                  >
                    <PenTool className="w-3 h-3 shrink-0" />
                    <span>Signatures</span>
                  </button>
                )}
                {canSaveQueryInFooter && (
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onAddTextToSavedText(trimmedQuery);
                    }}
                    title="Save to permanent Saved Text"
                    className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-700 hover:bg-slate-100/80 rounded px-1.5 py-0.5 transition-colors truncate max-w-[140px]"
                  >
                    <BookmarkPlus className="w-3 h-3 shrink-0" />
                    <span className="truncate">Save &ldquo;{trimmedQuery}&rdquo;</span>
                  </button>
                )}
              </div>
              <span className="text-[10px] text-slate-400 truncate">
                Click word or full row • Esc to hide
              </span>
            </>
          )}
        </div>

        {/* Right edge resize strip */}
        <div
          onPointerDown={(e) => handleResizePointerDown(e, 'right')}
          onDoubleClick={handleDoubleClickResetSize}
          title="Drag to resize width (double-click to reset)"
          className="absolute top-0 right-0 bottom-3 w-1.5 cursor-ew-resize hover:bg-blue-400/30"
        />

        {/* Bottom edge resize strip */}
        <div
          onPointerDown={(e) => handleResizePointerDown(e, 'bottom')}
          onDoubleClick={handleDoubleClickResetSize}
          title="Drag to resize height (double-click to reset)"
          className="absolute left-0 right-3 bottom-0 h-1.5 cursor-ns-resize hover:bg-blue-400/30"
        />

        {/* Corner resize handle */}
        <div
          onPointerDown={(e) => handleResizePointerDown(e, 'corner')}
          onDoubleClick={handleDoubleClickResetSize}
          title="Drag to resize popup (double-click to reset size)"
          className="absolute right-0 bottom-0 w-3.5 h-3.5 cursor-nwse-resize flex items-end justify-end p-0.5 text-slate-400 hover:text-blue-600"
        >
          <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
            <path
              d="M7 1L1 7M7 4.5L4.5 7"
              stroke="currentColor"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
          </svg>
        </div>
      </div>
    );
  }
);
FormSavedTextPopup.displayName = 'FormSavedTextPopup';
