import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BookmarkCheck,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Circle,
  Clipboard,
  Cloud,
  FileOutput,
  FilePlus2,
  FormInput,
  GripHorizontal,
  GripVertical,
  Highlighter,
  Keyboard,
  Layers,
  Mail,
  MessageSquare,
  Minus,
  Pencil,
  PenTool,
  Plus,
  RotateCcw,
  RotateCw,
  Ruler,
  Scan,
  Search,
  SearchCheck,
  Settings,
  SlidersHorizontal,
  Square,
  SquareDashed,
  Stamp,
  TextCursorInput,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { OverlayPortal } from '../utils/uiStacking';
import { UiSnapTouchSeams } from './UiSnapSeamOverlay';
import { useDraggableModalWindow } from '../hooks/useDraggableModalWindow';
import { ModalResizeHandles } from '../hooks/useModalResize';
import {
  MAIN_RIBBON_CATEGORIES,
  MAIN_RIBBON_ITEM_LIST,
  MAIN_RIBBON_ITEM_REGISTRY,
  MainRibbonEntry,
  MainRibbonItemId,
  MainRibbonItemMeta,
  MainRibbonItemSize,
  MainRibbonLayoutPrefs,
  MainRibbonMode,
  PackedRibbonColumn,
  cloneMainRibbonEntries,
  packMainRibbonEntries,
  resolveMainRibbonEntries,
} from '../utils/ribbonConfig';

export interface CustomizeRibbonModalProps {
  initialMode: MainRibbonMode;
  prefs: MainRibbonLayoutPrefs;
  showTagInput: boolean;
  onChangePrefs: (next: MainRibbonLayoutPrefs) => void;
  onResetMode: (mode: MainRibbonMode) => void;
  onClose: () => void;
}

const SIZE_LABELS: Record<MainRibbonItemSize, string> = {
  large: 'Large',
  medium: 'Medium',
  icon: 'Icon',
};

function renderItemIcon(id: MainRibbonItemId, className = 'w-3.5 h-3.5'): React.ReactNode {
  switch (id) {
    case 'typewriter':
      return <Keyboard className={className} />;
    case 'signature':
      return <PenTool className={className} />;
    case 'stamp':
      return <Stamp className={className} />;
    case 'quick-tag':
      return <SlidersHorizontal className={className} />;
    case 'highlight':
      return <Highlighter className={className} />;
    case 'area-highlight':
      return <SquareDashed className={className} />;
    case 'search-highlight':
      return <SearchCheck className={className} />;
    case 'rect':
      return <Square className={className} />;
    case 'arrow':
      return <ArrowUpRight className={className} />;
    case 'line':
      return <Minus className={className} />;
    case 'oval':
      return <Circle className={className} />;
    case 'cloud':
      return <Cloud className={className} />;
    case 'callout':
      return <MessageSquare className={className} />;
    case 'textbox':
      return <TextCursorInput className={className} />;
    case 'fix-scan':
      return <Scan className={className} />;
    case 'distance':
      return <Ruler className={className} />;
    case 'insert-pages':
      return <FilePlus2 className={className} />;
    case 'delete-pages':
      return <Trash2 className={className} />;
    case 'extract-pages':
      return <FileOutput className={className} />;
    case 'snapshot':
      return <Camera className={className} />;
    case 'clipboard':
      return <Clipboard className={className} />;
    case 'email-compress':
      return <Mail className={className} />;
    case 'create-forms':
      return <FormInput className={className} />;
    case 'fix-form':
      return <Wand2 className={className} />;
    case 'checkmark':
      return <Check className={className} />;
    case 'ink':
      return <Pencil className={className} />;
    case 'pages-panel':
      return <Layers className={className} />;
    case 'page-queue':
      return <Layers className={className} />;
    case 'saved-text':
      return <BookmarkCheck className={className} />;
    case 'rotate-left':
      return <RotateCcw className={className} />;
    case 'rotate-right':
      return <RotateCw className={className} />;
  }
}

function getPreviewShortLabel(id: MainRibbonItemId, size: MainRibbonItemSize): string {
  switch (id) {
    case 'typewriter':
      return 'Typewriter';
    case 'signature':
      return size === 'large' ? 'Sign' : 'Signatures';
    case 'stamp':
      return 'Stamps';
    case 'quick-tag':
      return 'Quick Tag';
    case 'highlight':
      return size === 'large' ? 'Highlight' : 'Text Highlight';
    case 'area-highlight':
      return size === 'large' ? 'Area' : 'Area Highlight';
    case 'search-highlight':
      return size === 'large' ? 'Search' : 'Search & Highlight';
    case 'rect':
      return 'Rectangle';
    case 'arrow':
      return 'Arrow';
    case 'line':
      return 'Line';
    case 'oval':
      return 'Oval';
    case 'cloud':
      return 'Cloud';
    case 'callout':
      return 'Callout';
    case 'textbox':
      return 'Textbox';
    case 'fix-scan':
      return 'Fix Scan';
    case 'distance':
      return 'Measure';
    case 'insert-pages':
      return 'Insert';
    case 'delete-pages':
      return 'Delete';
    case 'extract-pages':
      return 'Extract';
    case 'snapshot':
      return 'Snapshot';
    case 'clipboard':
      return 'Clipboard';
    case 'email-compress':
      return 'Email PDF';
    case 'create-forms':
      return size === 'large' ? 'Create\nForms' : 'Create Forms';
    case 'fix-form':
      return size === 'large' ? 'Fix\nForm' : 'Fix Form';
    case 'checkmark':
      return 'Checkmark';
    case 'ink':
      return 'Pen Draw';
    case 'pages-panel':
      return 'Pages';
    case 'page-queue':
      return 'Queue';
    case 'saved-text':
      return 'Saved Text';
    case 'rotate-left':
      return 'Rotate L';
    case 'rotate-right':
      return 'Rotate R';
  }
}

export const CustomizeRibbonModal: React.FC<CustomizeRibbonModalProps> = ({
  initialMode,
  prefs,
  showTagInput,
  onChangePrefs,
  onResetMode,
  onClose,
}) => {
  const [editingMode, setEditingMode] = useState<MainRibbonMode>(initialMode);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [dragFromIndex, setDragFromIndex] = useState<number | null>(null);
  const [dragOverInfo, setDragOverInfo] = useState<{
    index: number;
    position: 'before' | 'after';
  } | null>(null);

  const isTopmostRef = useRef(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const rowRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const {
    panelRef,
    touchingEdges,
    handleHeaderPointerDown,
    handleResizePointerDown,
    resetSize,
    panelPositionStyle,
  } = useDraggableModalWindow({
    id: 'customize-ribbon-modal',
    open: true,
    defaultSize: { width: 900, height: 650 },
    persistAnchor: false,
  });

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const activeInside = Boolean(
        panelRef.current &&
          document.activeElement &&
          panelRef.current.contains(document.activeElement)
      );
      if (!isTopmostRef.current && !activeInside) return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [panelRef]);

  const activeEntries = useMemo(
    () => resolveMainRibbonEntries(prefs, editingMode, { showTagInput }),
    [prefs, editingMode, showTagInput]
  );

  const isModeCustomized =
    editingMode === 'blueprint' ? prefs.blueprintMode !== null : prefs.defaultMode !== null;

  const activeItemIdSet = useMemo(() => {
    const set = new Set<MainRibbonItemId>();
    for (const entry of activeEntries) {
      if (entry.type === 'item') set.add(entry.id);
    }
    return set;
  }, [activeEntries]);

  const packedPreviewColumns = useMemo<PackedRibbonColumn[]>(
    () => packMainRibbonEntries(activeEntries, { showFixForm: true }),
    [activeEntries]
  );

  const commitModeEntries = useCallback(
    (nextEntries: MainRibbonEntry[]) => {
      const cloned = cloneMainRibbonEntries(nextEntries);
      const nextPrefs: MainRibbonLayoutPrefs = {
        ...prefs,
        defaultMode: editingMode === 'default' ? cloned : prefs.defaultMode,
        blueprintMode: editingMode === 'blueprint' ? cloned : prefs.blueprintMode,
      };
      onChangePrefs(nextPrefs);
    },
    [editingMode, onChangePrefs, prefs]
  );

  const handleAddItem = useCallback(
    (meta: MainRibbonItemMeta) => {
      if (activeItemIdSet.has(meta.id)) return;
      const next = cloneMainRibbonEntries(activeEntries);
      const newEntry: MainRibbonEntry = {
        type: 'item',
        id: meta.id,
        size: meta.defaultSize,
      };
      let insertAt = next.length;
      if (selectedIndex !== null && selectedIndex >= 0 && selectedIndex < next.length) {
        insertAt = selectedIndex + 1;
      }
      next.splice(insertAt, 0, newEntry);
      commitModeEntries(next);
      setSelectedIndex(insertAt);
      requestAnimationFrame(() => {
        rowRefs.current.get(insertAt)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
    },
    [activeEntries, activeItemIdSet, commitModeEntries, selectedIndex]
  );

  const handleAddDivider = useCallback(() => {
    const next = cloneMainRibbonEntries(activeEntries);
    let insertAt: number | null = null;

    // Prefer inserting right after the selected row if it sits cleanly between two non-dividers
    if (selectedIndex !== null && selectedIndex >= 0 && selectedIndex < next.length) {
      const prevEntry = next[selectedIndex];
      const afterEntry = next[selectedIndex + 1];
      if (prevEntry?.type === 'item' && afterEntry?.type === 'item') {
        insertAt = selectedIndex + 1;
      }
    }

    // Otherwise find the last adjacent pair of items so the divider is immediately valid & visible
    if (insertAt === null) {
      for (let i = next.length - 1; i >= 1; i--) {
        if (next[i].type === 'item' && next[i - 1].type === 'item') {
          insertAt = i;
          break;
        }
      }
    }

    if (insertAt === null) {
      insertAt = next.length;
    }

    next.splice(insertAt, 0, { type: 'divider' });
    commitModeEntries(next);
    setSelectedIndex(insertAt);
    requestAnimationFrame(() => {
      rowRefs.current.get(insertAt)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  }, [activeEntries, commitModeEntries, selectedIndex]);

  const handleRemoveAt = useCallback(
    (index: number) => {
      if (index < 0 || index >= activeEntries.length) return;
      const next = cloneMainRibbonEntries(activeEntries);
      next.splice(index, 1);
      commitModeEntries(next);
      setSelectedIndex((prev) => {
        if (prev === null) return null;
        if (prev === index) return Math.min(index, next.length - 1);
        if (prev > index) return prev - 1;
        return prev;
      });
    },
    [activeEntries, commitModeEntries]
  );

  const handleMoveEntry = useCallback(
    (fromIdx: number, toIdx: number) => {
      if (
        fromIdx === toIdx ||
        fromIdx < 0 ||
        fromIdx >= activeEntries.length ||
        toIdx < 0 ||
        toIdx >= activeEntries.length
      ) {
        return;
      }
      const next = cloneMainRibbonEntries(activeEntries);
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      commitModeEntries(next);
      setSelectedIndex(toIdx);
    },
    [activeEntries, commitModeEntries]
  );

  const handleChangeItemSize = useCallback(
    (index: number, nextSize: MainRibbonItemSize) => {
      const target = activeEntries[index];
      if (!target || target.type !== 'item') return;
      const meta = MAIN_RIBBON_ITEM_REGISTRY[target.id];
      if (!meta || !meta.supportedSizes.includes(nextSize)) return;
      if (target.size === nextSize) return;
      const next = cloneMainRibbonEntries(activeEntries);
      next[index] = { type: 'item', id: target.id, size: nextSize };
      commitModeEntries(next);
    },
    [activeEntries, commitModeEntries]
  );

  const handleJumpToPreviewItem = useCallback(
    (id: MainRibbonItemId) => {
      const idx = activeEntries.findIndex((e) => e.type === 'item' && e.id === id);
      if (idx >= 0) {
        setSelectedIndex(idx);
        rowRefs.current.get(idx)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    },
    [activeEntries]
  );

  const groupedAvailableItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const available = MAIN_RIBBON_ITEM_LIST.filter((meta) => {
      if (activeItemIdSet.has(meta.id)) return false;
      if (!q) return true;
      return (
        meta.label.toLowerCase().includes(q) ||
        meta.category.toLowerCase().includes(q) ||
        meta.description.toLowerCase().includes(q) ||
        meta.id.toLowerCase().includes(q)
      );
    });

    return MAIN_RIBBON_CATEGORIES.map((category) => ({
      category,
      items: available.filter((item) => item.category === category),
    })).filter((group) => group.items.length > 0);
  }, [activeItemIdSet, searchQuery]);

  const totalAvailableCount = useMemo(
    () => MAIN_RIBBON_ITEM_LIST.length - activeItemIdSet.size,
    [activeItemIdSet.size]
  );

  const dividerCount = useMemo(
    () => activeEntries.filter((e) => e.type === 'divider').length,
    [activeEntries]
  );

  const selectedItemId = useMemo<MainRibbonItemId | null>(() => {
    if (selectedIndex === null) return null;
    const entry = activeEntries[selectedIndex];
    return entry && entry.type === 'item' ? entry.id : null;
  }, [activeEntries, selectedIndex]);

  const handleRowDragStart = (index: number, e: React.DragEvent<HTMLDivElement>) => {
    setDragFromIndex(index);
    setSelectedIndex(index);
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData('text/plain', String(index));
    } catch {
      // ignore restricted dataTransfer
    }
  };

  const handleRowDragOver = (index: number, e: React.DragEvent<HTMLDivElement>) => {
    if (dragFromIndex === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    const position: 'before' | 'after' =
      e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    setDragOverInfo((prev) =>
      prev && prev.index === index && prev.position === position ? prev : { index, position }
    );
  };

  const handleRowDrop = (index: number, e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (dragFromIndex === null) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const position: 'before' | 'after' =
      e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    let targetIdx = position === 'after' ? index + 1 : index;
    if (dragFromIndex < targetIdx) {
      targetIdx -= 1;
    }
    targetIdx = Math.max(0, Math.min(activeEntries.length - 1, targetIdx));
    handleMoveEntry(dragFromIndex, targetIdx);
    setDragFromIndex(null);
    setDragOverInfo(null);
  };

  const handleRowDragEnd = () => {
    setDragFromIndex(null);
    setDragOverInfo(null);
  };

  const renderPreviewLargeTile = (id: MainRibbonItemId) => {
    const meta = MAIN_RIBBON_ITEM_REGISTRY[id];
    const isSelected = selectedItemId === id;
    const isContextual = meta.visibility === 'when-has-form-fields';
    const label = getPreviewShortLabel(id, 'large');
    const isBundledSplit = id === 'typewriter' || id === 'pages-panel';

    if (isBundledSplit) {
      const subLabel = id === 'typewriter' ? 'Saved Text' : 'Queue';
      return (
        <button
          type="button"
          onClick={() => handleJumpToPreviewItem(id)}
          title={`${meta.label} (Large — click to select)`}
          className={`flex flex-col items-stretch justify-between h-[64px] min-w-[66px] px-1 py-0.5 rounded border transition-colors shrink-0 ${
            isSelected
              ? 'border-blue-500 bg-blue-50 text-blue-700 ring-1 ring-blue-300'
              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          <div className="flex flex-col items-center justify-center flex-1 leading-none">
            {renderItemIcon(id, 'w-4 h-4')}
            <span className="text-[9.5px] font-semibold mt-0.5 whitespace-nowrap">{label}</span>
          </div>
          <div className="border-t border-slate-200 pt-0.5 text-[8.5px] font-medium text-slate-500 text-center leading-none whitespace-nowrap">
            {subLabel} ▾
          </div>
        </button>
      );
    }

    return (
      <button
        type="button"
        onClick={() => handleJumpToPreviewItem(id)}
        title={`${meta.label} (Large${isContextual ? ' · Contextual' : ''} — click to select)`}
        className={`relative flex flex-col items-center justify-center h-[64px] min-w-[54px] px-2 rounded border transition-colors shrink-0 ${
          isSelected
            ? 'border-blue-500 bg-blue-50 text-blue-700 ring-1 ring-blue-300'
            : isContextual
            ? 'border-dashed border-amber-300 bg-amber-50/70 text-amber-800 hover:bg-amber-50'
            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
        }`}
      >
        {renderItemIcon(id, 'w-4 h-4')}
        <span className="text-[9.5px] font-semibold mt-1 leading-[1.08] text-center whitespace-pre-line">
          {label}
        </span>
      </button>
    );
  };

  const renderPreviewMediumButton = (id: MainRibbonItemId) => {
    const meta = MAIN_RIBBON_ITEM_REGISTRY[id];
    const isSelected = selectedItemId === id;
    const isContextual = meta.visibility === 'when-has-form-fields';

    if (id === 'quick-tag') {
      return (
        <button
          type="button"
          onClick={() => handleJumpToPreviewItem(id)}
          title="Quick Tag (Medium only — click to select)"
          className={`flex items-center justify-between gap-1 h-[21px] min-w-[108px] w-full px-1.5 rounded border text-[9.5px] transition-colors ${
            isSelected
              ? 'border-blue-500 bg-blue-50 text-blue-700 ring-1 ring-blue-300'
              : 'border-slate-300 bg-white text-slate-500 hover:border-slate-400'
          }`}
        >
          <span className="truncate font-medium">Quick Tag...</span>
          <Settings className="w-2.5 h-2.5 shrink-0 opacity-70" />
        </button>
      );
    }

    const showChevron = id === 'signature' || id === 'stamp';
    return (
      <button
        type="button"
        onClick={() => handleJumpToPreviewItem(id)}
        title={`${meta.label} (Medium${isContextual ? ' · Contextual' : ''} — click to select)`}
        className={`flex items-center gap-1 h-[21px] w-full px-1.5 rounded border text-[10px] font-medium whitespace-nowrap transition-colors ${
          isSelected
            ? 'border-blue-500 bg-blue-50 text-blue-700 ring-1 ring-blue-300'
            : isContextual
            ? 'border-dashed border-amber-300 bg-amber-50/70 text-amber-800 hover:bg-amber-50'
            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
        }`}
      >
        <span className="shrink-0">{renderItemIcon(id, 'w-3 h-3')}</span>
        <span className="flex-1 text-left truncate">{getPreviewShortLabel(id, 'medium')}</span>
        {showChevron && <ChevronDown className="w-2.5 h-2.5 shrink-0 opacity-60" />}
      </button>
    );
  };

  const renderPreviewIconButton = (id: MainRibbonItemId) => {
    const meta = MAIN_RIBBON_ITEM_REGISTRY[id];
    const isSelected = selectedItemId === id;
    const isContextual = meta.visibility === 'when-has-form-fields';

    return (
      <button
        type="button"
        onClick={() => handleJumpToPreviewItem(id)}
        title={`${meta.label} (Icon${isContextual ? ' · Contextual' : ''} — click to select)`}
        className={`flex items-center justify-center w-[21px] h-[21px] rounded border transition-colors shrink-0 ${
          isSelected
            ? 'border-blue-500 bg-blue-50 text-blue-700 ring-1 ring-blue-300'
            : isContextual
            ? 'border-dashed border-amber-300 bg-amber-50/70 text-amber-800 hover:bg-amber-50'
            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
        }`}
      >
        {renderItemIcon(id, 'w-3 h-3')}
      </button>
    );
  };

  return (
    <OverlayPortal id="customize-ribbon-modal">
      {({ zIndex, bringToFront, isTopmost }) => {
        isTopmostRef.current = isTopmost;
        return (
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="false"
            aria-label="Customize Main Ribbon"
            data-overlay-floating="true"
            onPointerDownCapture={bringToFront}
            style={{ ...panelPositionStyle, zIndex }}
            className="fixed pointer-events-auto bg-white rounded-lg border border-slate-200/90 shadow-2xl ring-1 ring-slate-900/15 overflow-hidden flex flex-col"
          >
            {/* Header */}
            <div
              onPointerDown={handleHeaderPointerDown}
              className="shrink-0 flex items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-200 bg-slate-50 cursor-grab active:cursor-grabbing select-none"
            >
              <div className="flex items-center gap-2 min-w-0">
                <GripHorizontal className="w-4 h-4 text-slate-400 shrink-0" />
                <SlidersHorizontal className="w-4 h-4 text-blue-600 shrink-0" />
                <h3 className="text-sm font-semibold text-slate-900 truncate">
                  Customize Main Ribbon (Home)
                </h3>
              </div>

              {/* Mode switcher tabs */}
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="flex items-center gap-1 p-0.5 rounded-md bg-slate-200/80 border border-slate-200 shrink-0"
              >
                <button
                  type="button"
                  onClick={() => {
                    setEditingMode('default');
                    setSelectedIndex(null);
                  }}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors flex items-center gap-1.5 ${
                    editingMode === 'default'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <span>Default Mode</span>
                  {prefs.defaultMode !== null && (
                    <span
                      className="w-1.5 h-1.5 rounded-full bg-blue-500"
                      title="Customized"
                    />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingMode('blueprint');
                    setSelectedIndex(null);
                  }}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors flex items-center gap-1.5 ${
                    editingMode === 'blueprint'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <span>Blueprint Mode</span>
                  {prefs.blueprintMode !== null && (
                    <span
                      className="w-1.5 h-1.5 rounded-full bg-blue-500"
                      title="Customized"
                    />
                  )}
                </button>
              </div>

              <button
                type="button"
                onClick={onClose}
                onPointerDown={(e) => e.stopPropagation()}
                aria-label="Close Customize Main Ribbon"
                className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-200/70 transition-colors shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Live 66px Ribbon Mini-Preview */}
            <div className="shrink-0 px-4 pt-3 pb-2.5 border-b border-slate-200 bg-slate-50/60">
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Live Preview — {editingMode === 'blueprint' ? 'Blueprint' : 'Default'} Home Ribbon
                </div>
                <div className="text-[11px] text-slate-500">
                  Click any preview button to highlight it below
                </div>
              </div>
              <div className="rounded-md border border-slate-200 bg-white px-2 overflow-x-auto">
                <div className="h-[66px] flex items-center gap-1 w-max py-0.5">
                  {/* Pinned ModeToolStack stub */}
                  <div
                    title="Pinned far-left across all tabs (Hand / Text / Annot)"
                    className="flex flex-col justify-center gap-0.5 pr-2 mr-0.5 border-r border-slate-200 h-[56px] shrink-0 select-none opacity-75"
                  >
                    <div className="h-[17px] px-1.5 rounded bg-slate-100 border border-slate-200 text-[9px] font-medium text-slate-500 flex items-center">
                      Hand
                    </div>
                    <div className="h-[17px] px-1.5 rounded bg-slate-100 border border-slate-200 text-[9px] font-medium text-slate-500 flex items-center">
                      Text
                    </div>
                    <div className="h-[17px] px-1.5 rounded bg-slate-100 border border-slate-200 text-[9px] font-medium text-slate-500 flex items-center">
                      Annot
                    </div>
                  </div>

                  {packedPreviewColumns.length === 0 ? (
                    <div className="text-xs text-slate-400 italic px-3">
                      No items on the Home ribbon yet. Add tools from the Available Items list.
                    </div>
                  ) : (
                    packedPreviewColumns.map((col, colIdx) => {
                      if (col.kind === 'divider') {
                        return (
                          <div
                            key={`preview-div-${colIdx}`}
                            className="h-[52px] border-r border-slate-200 mx-1 shrink-0"
                            aria-hidden="true"
                          />
                        );
                      }
                      if (col.kind === 'large') {
                        return (
                          <div key={`preview-large-${col.entry.id}`} className="shrink-0">
                            {renderPreviewLargeTile(col.entry.id)}
                          </div>
                        );
                      }
                      if (col.kind === 'medium-stack') {
                        return (
                          <div
                            key={`preview-med-${colIdx}-${col.entries.map((e) => e.id).join('_')}`}
                            className="flex flex-col justify-center items-stretch gap-0.5 shrink-0 h-[64px]"
                          >
                            {col.entries.map((entry) => (
                              <React.Fragment key={entry.id}>
                                {renderPreviewMediumButton(entry.id)}
                              </React.Fragment>
                            ))}
                          </div>
                        );
                      }
                      return (
                        <div
                          key={`preview-icon-${colIdx}-${col.entries.map((e) => e.id).join('_')}`}
                          className="flex flex-col justify-center items-center gap-0.5 shrink-0 h-[64px]"
                        >
                          {col.entries.map((entry) => (
                            <React.Fragment key={entry.id}>
                              {renderPreviewIconButton(entry.id)}
                            </React.Fragment>
                          ))}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

            {/* Two-Column Editor */}
            <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-12 divide-y md:divide-y-0 md:divide-x divide-slate-200 overflow-hidden">
              {/* Left Column: Available Items */}
              <div className="md:col-span-5 flex flex-col min-h-0 bg-slate-50/40">
                <div className="shrink-0 p-3 border-b border-slate-200 space-y-2 bg-white">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900">
                      Available Items ({totalAvailableCount})
                    </span>
                    <button
                      type="button"
                      onClick={handleAddDivider}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white text-[11px] font-medium text-slate-700 hover:bg-slate-100 transition-colors"
                      title="Insert a vertical divider into the ribbon"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Add Divider</span>
                    </button>
                  </div>

                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search available items..."
                      className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        aria-label="Clear search"
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
                  {groupedAvailableItems.length === 0 ? (
                    <div className="text-center py-8 px-4 text-xs text-slate-500">
                      {totalAvailableCount === 0
                        ? 'All available ribbon items are currently on the Home ribbon.'
                        : 'No available items match your search.'}
                    </div>
                  ) : (
                    groupedAvailableItems.map(({ category, items }) => (
                      <div key={category} className="space-y-1.5">
                        <div className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 px-1">
                          {category}
                        </div>
                        <div className="space-y-1">
                          {items.map((meta) => (
                            <div
                              key={meta.id}
                              className="flex items-start justify-between gap-2 p-2 rounded-md border border-slate-200 bg-white hover:border-slate-300 transition-colors"
                            >
                              <div className="flex items-start gap-2 min-w-0">
                                <span className="mt-0.5 p-1 rounded bg-slate-100 text-slate-700 shrink-0">
                                  {renderItemIcon(meta.id, 'w-3.5 h-3.5')}
                                </span>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="text-xs font-semibold text-slate-900">
                                      {meta.label}
                                    </span>
                                    {meta.visibility === 'when-has-form-fields' && (
                                      <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-[9.5px] font-medium text-amber-700 leading-none">
                                        Contextual
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-[11px] text-slate-500 leading-snug mt-0.5">
                                    {meta.description}
                                  </p>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleAddItem(meta)}
                                className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded bg-blue-600 text-white text-[11px] font-medium hover:bg-blue-700 transition-colors"
                                title={`Add ${meta.label} to Home ribbon`}
                              >
                                <Plus className="w-3 h-3" />
                                <span>Add</span>
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Right Column: Current Ribbon Order */}
              <div className="md:col-span-7 flex flex-col min-h-0 bg-white">
                <div className="shrink-0 px-3 py-2.5 border-b border-slate-200 flex items-center justify-between gap-2 bg-white">
                  <div className="text-xs font-semibold text-slate-900">
                    Current Ribbon Order ({activeItemIdSet.size} items
                    {dividerCount > 0 ? `, ${dividerCount} dividers` : ''})
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Drag rows or use arrows to reorder
                  </div>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-1">
                  {activeEntries.length === 0 ? (
                    <div className="text-center py-10 px-4 text-xs text-slate-500 border border-dashed border-slate-200 rounded-md">
                      Your Home ribbon is empty. Add tools from the left panel or click{' '}
                      <span className="font-semibold text-slate-700">Reset to Default</span>.
                    </div>
                  ) : (
                    activeEntries.map((entry, idx) => {
                      const isSelected = selectedIndex === idx;
                      const isDragging = dragFromIndex === idx;
                      const isDropBefore =
                        dragOverInfo?.index === idx && dragOverInfo.position === 'before';
                      const isDropAfter =
                        dragOverInfo?.index === idx && dragOverInfo.position === 'after';

                      if (entry.type === 'divider') {
                        return (
                          <div
                            key={`divider-${idx}`}
                            ref={(el) => {
                              if (el) rowRefs.current.set(idx, el);
                              else rowRefs.current.delete(idx);
                            }}
                            draggable
                            onClick={() => setSelectedIndex(idx)}
                            onDragStart={(e) => handleRowDragStart(idx, e)}
                            onDragOver={(e) => handleRowDragOver(idx, e)}
                            onDrop={(e) => handleRowDrop(idx, e)}
                            onDragEnd={handleRowDragEnd}
                            className={`relative flex items-center justify-between gap-2 px-2 py-1.5 rounded-md border transition-colors select-none cursor-grab active:cursor-grabbing ${
                              isDragging
                                ? 'opacity-40 border-blue-300 bg-blue-50/40'
                                : isSelected
                                ? 'border-blue-400 bg-blue-50/60'
                                : 'border-dashed border-slate-300 bg-slate-50/80 hover:border-slate-400'
                            }`}
                          >
                            {isDropBefore && (
                              <div className="absolute -top-1 left-1 right-1 h-0.5 rounded-full bg-blue-500 pointer-events-none" />
                            )}
                            {isDropAfter && (
                              <div className="absolute -bottom-1 left-1 right-1 h-0.5 rounded-full bg-blue-500 pointer-events-none" />
                            )}
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              <GripVertical className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <div className="flex items-center gap-2 flex-1 min-w-0">
                                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 shrink-0">
                                  Divider
                                </span>
                                <div className="h-px flex-1 bg-slate-300" />
                              </div>
                            </div>

                            <div className="flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleMoveEntry(idx, idx - 1);
                                }}
                                aria-label="Move divider up"
                                title="Move up"
                                className="p-1 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 disabled:opacity-30 disabled:pointer-events-none"
                              >
                                <ChevronUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === activeEntries.length - 1}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleMoveEntry(idx, idx + 1);
                                }}
                                aria-label="Move divider down"
                                title="Move down"
                                className="p-1 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 disabled:opacity-30 disabled:pointer-events-none"
                              >
                                <ChevronDown className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleRemoveAt(idx);
                                }}
                                aria-label="Remove divider"
                                title="Remove divider"
                                className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      }

                      const meta = MAIN_RIBBON_ITEM_REGISTRY[entry.id];
                      if (!meta) return null;

                      return (
                        <div
                          key={`item-${entry.id}`}
                          ref={(el) => {
                            if (el) rowRefs.current.set(idx, el);
                            else rowRefs.current.delete(idx);
                          }}
                          draggable
                          onClick={() => setSelectedIndex(idx)}
                          onDragStart={(e) => handleRowDragStart(idx, e)}
                          onDragOver={(e) => handleRowDragOver(idx, e)}
                          onDrop={(e) => handleRowDrop(idx, e)}
                          onDragEnd={handleRowDragEnd}
                          className={`relative flex items-center justify-between gap-2 px-2 py-1.5 rounded-md border transition-colors select-none cursor-grab active:cursor-grabbing ${
                            isDragging
                              ? 'opacity-40 border-blue-300 bg-blue-50/40'
                              : isSelected
                              ? 'border-blue-400 bg-blue-50/60'
                              : 'border-slate-200 bg-white hover:border-slate-300'
                          }`}
                        >
                          {isDropBefore && (
                            <div className="absolute -top-1 left-1 right-1 h-0.5 rounded-full bg-blue-500 pointer-events-none" />
                          )}
                          {isDropAfter && (
                            <div className="absolute -bottom-1 left-1 right-1 h-0.5 rounded-full bg-blue-500 pointer-events-none" />
                          )}

                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            <GripVertical className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="p-1 rounded bg-slate-100 text-slate-700 shrink-0">
                              {renderItemIcon(meta.id, 'w-3.5 h-3.5')}
                            </span>
                            <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                              <span className="text-xs font-semibold text-slate-900 truncate">
                                {meta.label}
                              </span>
                              <span className="text-[10px] text-slate-400 hidden sm:inline">
                                {meta.category}
                              </span>
                              {meta.visibility === 'when-has-form-fields' && (
                                <span
                                  className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-[9.5px] font-medium text-amber-700 leading-none"
                                  title="Shown automatically only when the active PDF contains form fields"
                                >
                                  Contextual
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Per-item size selector */}
                          <div
                            className="flex items-center gap-0.5 p-0.5 rounded bg-slate-100 border border-slate-200 shrink-0"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {meta.supportedSizes.map((sizeOption) => {
                              const active = entry.size === sizeOption;
                              return (
                                <button
                                  key={sizeOption}
                                  type="button"
                                  onClick={() => handleChangeItemSize(idx, sizeOption)}
                                  className={`px-1.5 py-0.5 rounded text-[10.5px] font-medium transition-colors ${
                                    active
                                      ? 'bg-white text-blue-700 shadow-sm border border-slate-200/80'
                                      : 'text-slate-600 hover:text-slate-900'
                                  }`}
                                >
                                  {SIZE_LABELS[sizeOption]}
                                </button>
                              );
                            })}
                          </div>

                          {/* Accessible Up / Down + Remove controls */}
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleMoveEntry(idx, idx - 1);
                              }}
                              aria-label={`Move ${meta.label} up`}
                              title="Move up"
                              className="p-1 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 disabled:opacity-30 disabled:pointer-events-none"
                            >
                              <ChevronUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === activeEntries.length - 1}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleMoveEntry(idx, idx + 1);
                              }}
                              aria-label={`Move ${meta.label} down`}
                              title="Move down"
                              className="p-1 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 disabled:opacity-30 disabled:pointer-events-none"
                            >
                              <ChevronDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleRemoveAt(idx);
                              }}
                              aria-label={`Remove ${meta.label}`}
                              title={`Remove ${meta.label}`}
                              className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

            {/* Footer */}
            <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-2.5 border-t border-slate-200 bg-slate-50">
              <button
                type="button"
                disabled={!isModeCustomized}
                onClick={() => {
                  onResetMode(editingMode);
                  setSelectedIndex(null);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-45 disabled:pointer-events-none transition-colors"
                title={`Reset ${editingMode === 'blueprint' ? 'Blueprint' : 'Default'} Home ribbon to factory layout`}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>
                  Reset {editingMode === 'blueprint' ? 'Blueprint' : 'Default'} to Default
                </span>
              </button>

              <span className="text-[11px] text-slate-500 hidden sm:inline">
                Changes save immediately for {editingMode === 'blueprint' ? 'Blueprint' : 'Default'}{' '}
                mode
              </span>

              <button
                type="button"
                onClick={onClose}
                className="px-4 py-1.5 rounded-md bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 transition-colors"
              >
                Close
              </button>
            </div>

            <UiSnapTouchSeams touchingEdges={touchingEdges} />
            <ModalResizeHandles
              onResizePointerDown={handleResizePointerDown}
              onDoubleClickReset={resetSize}
              label="Resize Customize Main Ribbon"
            />
          </div>
        );
      }}
    </OverlayPortal>
  );
};
