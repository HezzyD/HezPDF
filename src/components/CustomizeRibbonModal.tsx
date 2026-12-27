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
  FilePenLine,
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
  Redo2,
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
  Undo2,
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
  MainRibbonItemEntry,
  MainRibbonItemId,
  MainRibbonItemMeta,
  MainRibbonItemSize,
  MainRibbonLayoutPrefs,
  MainRibbonMode,
  PackedRibbonColumn,
  canBeMainRibbonSubItem,
  cloneMainRibbonEntries,
  getUsedMainRibbonItemIds,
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

interface RibbonHistorySnapshot {
  defaultMode: MainRibbonEntry[] | null;
  blueprintMode: MainRibbonEntry[] | null;
  editMode: MainRibbonMode;
}

const MAX_RIBBON_HISTORY = 50;

function createHistorySnapshot(
  prefs: MainRibbonLayoutPrefs,
  editMode: MainRibbonMode
): RibbonHistorySnapshot {
  return {
    defaultMode: prefs.defaultMode ? cloneMainRibbonEntries(prefs.defaultMode) : null,
    blueprintMode: prefs.blueprintMode ? cloneMainRibbonEntries(prefs.blueprintMode) : null,
    editMode,
  };
}

function isTextInputTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') {
    const inputType = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return (
      inputType === 'text' ||
      inputType === 'search' ||
      inputType === 'url' ||
      inputType === 'tel' ||
      inputType === 'email' ||
      inputType === 'password' ||
      inputType === 'number'
    );
  }
  return false;
}

const VerticalDividerIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    className={className}
    aria-hidden="true"
  >
    <line x1="8" y1="2.25" x2="8" y2="13.75" />
    <line x1="4" y1="5" x2="4" y2="11" strokeOpacity="0.35" strokeWidth="1.25" />
    <line x1="12" y1="5" x2="12" y2="11" strokeOpacity="0.35" strokeWidth="1.25" />
  </svg>
);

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
    case 'flat-edit':
      return <FilePenLine className={className} />;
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

function getPreviewShortLabel(
  id: MainRibbonItemId,
  variant: 'large' | 'medium' | 'sub'
): string {
  switch (id) {
    case 'typewriter':
      return 'Typewriter';
    case 'signature':
      return variant === 'sub' ? 'Sign' : 'Signatures';
    case 'stamp':
      return 'Stamps';
    case 'quick-tag':
      return 'Quick Tag';
    case 'highlight':
      return variant === 'medium' ? 'Text Highlight' : 'Highlight';
    case 'area-highlight':
      return variant === 'medium' ? 'Area Highlight' : 'Area HL';
    case 'search-highlight':
      return variant === 'medium' ? 'Search & Highlight' : 'Search HL';
    case 'rect':
      return variant === 'sub' ? 'Rect' : 'Rectangle';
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
      return variant === 'sub' ? 'Email' : 'Email PDF';
    case 'create-forms':
      return variant === 'sub' ? 'Forms' : 'Create Forms';
    case 'flat-edit':
      return variant === 'sub' ? 'Edit PDF' : 'Edit Flat PDF';
    case 'fix-form':
      return 'Fix Form';
    case 'checkmark':
      return variant === 'sub' ? 'Check' : 'Checkmark';
    case 'ink':
      return variant === 'sub' ? 'Pen' : 'Pen Draw';
    case 'pages-panel':
      return 'Pages';
    case 'page-queue':
      return 'Queue';
    case 'saved-text':
      return 'Saved Text';
    case 'rotate-left':
      return variant === 'medium' ? 'Rotate Left' : 'Rotate L';
    case 'rotate-right':
      return variant === 'medium' ? 'Rotate Right' : 'Rotate R';
  }
}

function itemHasChevron(id: MainRibbonItemId): boolean {
  return id === 'saved-text' || id === 'signature' || id === 'stamp';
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
  const [rowContextMenu, setRowContextMenu] = useState<{
    index: number;
    x: number;
    y: number;
  } | null>(null);

  const [undoStack, setUndoStack] = useState<RibbonHistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<RibbonHistorySnapshot[]>([]);

  const isTopmostRef = useRef(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const editingModeRef = useRef(editingMode);
  editingModeRef.current = editingMode;
  const undoStackRef = useRef<RibbonHistorySnapshot[]>([]);
  const redoStackRef = useRef<RibbonHistorySnapshot[]>([]);
  const rowRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const rowContextMenuRef = useRef<HTMLDivElement | null>(null);

  const pushHistorySnapshot = useCallback((modeForSnapshot?: MainRibbonMode) => {
    const snap = createHistorySnapshot(
      prefsRef.current,
      modeForSnapshot ?? editingModeRef.current
    );
    const nextUndo = [...undoStackRef.current, snap];
    if (nextUndo.length > MAX_RIBBON_HISTORY) {
      nextUndo.splice(0, nextUndo.length - MAX_RIBBON_HISTORY);
    }
    undoStackRef.current = nextUndo;
    redoStackRef.current = [];
    setUndoStack(nextUndo);
    setRedoStack([]);
  }, []);

  const handleUndo = useCallback(() => {
    const currentUndo = undoStackRef.current;
    if (currentUndo.length === 0) return;
    const target = currentUndo[currentUndo.length - 1];
    const nextUndo = currentUndo.slice(0, -1);
    const currentSnap = createHistorySnapshot(prefsRef.current, target.editMode);
    const nextRedo = [...redoStackRef.current, currentSnap];
    if (nextRedo.length > MAX_RIBBON_HISTORY) {
      nextRedo.splice(0, nextRedo.length - MAX_RIBBON_HISTORY);
    }
    undoStackRef.current = nextUndo;
    redoStackRef.current = nextRedo;
    setUndoStack(nextUndo);
    setRedoStack(nextRedo);

    const restoredPrefs: MainRibbonLayoutPrefs = {
      ...prefsRef.current,
      defaultMode: target.defaultMode ? cloneMainRibbonEntries(target.defaultMode) : null,
      blueprintMode: target.blueprintMode ? cloneMainRibbonEntries(target.blueprintMode) : null,
    };
    prefsRef.current = restoredPrefs;
    onChangePrefs(restoredPrefs);
    if (editingModeRef.current !== target.editMode) {
      editingModeRef.current = target.editMode;
      setEditingMode(target.editMode);
    }
    setSelectedIndex(null);
    setRowContextMenu(null);
  }, [onChangePrefs]);

  const handleRedo = useCallback(() => {
    const currentRedo = redoStackRef.current;
    if (currentRedo.length === 0) return;
    const target = currentRedo[currentRedo.length - 1];
    const nextRedo = currentRedo.slice(0, -1);
    const currentSnap = createHistorySnapshot(prefsRef.current, target.editMode);
    const nextUndo = [...undoStackRef.current, currentSnap];
    if (nextUndo.length > MAX_RIBBON_HISTORY) {
      nextUndo.splice(0, nextUndo.length - MAX_RIBBON_HISTORY);
    }
    undoStackRef.current = nextUndo;
    redoStackRef.current = nextRedo;
    setUndoStack(nextUndo);
    setRedoStack(nextRedo);

    const restoredPrefs: MainRibbonLayoutPrefs = {
      ...prefsRef.current,
      defaultMode: target.defaultMode ? cloneMainRibbonEntries(target.defaultMode) : null,
      blueprintMode: target.blueprintMode ? cloneMainRibbonEntries(target.blueprintMode) : null,
    };
    prefsRef.current = restoredPrefs;
    onChangePrefs(restoredPrefs);
    if (editingModeRef.current !== target.editMode) {
      editingModeRef.current = target.editMode;
      setEditingMode(target.editMode);
    }
    setSelectedIndex(null);
    setRowContextMenu(null);
  }, [onChangePrefs]);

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
    defaultSize: { width: 920, height: 660 },
    persistAnchor: false,
  });

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;

      // Local modal Undo / Redo shortcuts (Ctrl/Cmd+Z, Ctrl/Cmd+Y, Ctrl/Cmd+Shift+Z)
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const lowerKey = e.key.toLowerCase();
        const isUndoShortcut = lowerKey === 'z' && !e.shiftKey;
        const isRedoShortcut =
          (lowerKey === 'y' && !e.shiftKey) || (lowerKey === 'z' && e.shiftKey);
        if ((isUndoShortcut || isRedoShortcut) && isTopmostRef.current) {
          if (isTextInputTarget(e.target) || isTextInputTarget(document.activeElement)) {
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          if (isUndoShortcut) {
            handleUndo();
          } else {
            handleRedo();
          }
          return;
        }
      }

      if (e.key !== 'Escape') return;
      if (rowContextMenu) {
        e.preventDefault();
        e.stopPropagation();
        setRowContextMenu(null);
        return;
      }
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
  }, [panelRef, rowContextMenu, handleUndo, handleRedo]);

  useEffect(() => {
    if (!rowContextMenu) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (rowContextMenuRef.current?.contains(e.target as Node)) return;
      setRowContextMenu(null);
    };
    const dismiss = () => setRowContextMenu(null);
    window.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('resize', dismiss);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [rowContextMenu]);

  const activeEntries = useMemo(
    () => resolveMainRibbonEntries(prefs, editingMode, { showTagInput }),
    [prefs, editingMode, showTagInput]
  );

  const isModeCustomized =
    editingMode === 'blueprint' ? prefs.blueprintMode !== null : prefs.defaultMode !== null;

  const usedItemIdSet = useMemo(() => getUsedMainRibbonItemIds(activeEntries), [activeEntries]);

  const packedPreviewColumns = useMemo<PackedRibbonColumn[]>(
    () => packMainRibbonEntries(activeEntries, { showFixForm: true }),
    [activeEntries]
  );

  const commitModeEntries = useCallback(
    (nextEntries: MainRibbonEntry[]) => {
      pushHistorySnapshot(editingMode);
      const cloned = cloneMainRibbonEntries(nextEntries);
      const nextPrefs: MainRibbonLayoutPrefs = {
        ...prefsRef.current,
        defaultMode: editingMode === 'default' ? cloned : prefsRef.current.defaultMode,
        blueprintMode: editingMode === 'blueprint' ? cloned : prefsRef.current.blueprintMode,
      };
      prefsRef.current = nextPrefs;
      onChangePrefs(nextPrefs);
    },
    [editingMode, onChangePrefs, pushHistorySnapshot]
  );

  const handleResetCurrentMode = useCallback(() => {
    if (!isModeCustomized) return;
    pushHistorySnapshot(editingMode);
    prefsRef.current = {
      ...prefsRef.current,
      defaultMode: editingMode === 'default' ? null : prefsRef.current.defaultMode,
      blueprintMode: editingMode === 'blueprint' ? null : prefsRef.current.blueprintMode,
    };
    onResetMode(editingMode);
    setSelectedIndex(null);
    setRowContextMenu(null);
  }, [editingMode, isModeCustomized, onResetMode, pushHistorySnapshot]);

  const handleAddItem = useCallback(
    (meta: MainRibbonItemMeta) => {
      if (usedItemIdSet.has(meta.id)) return;
      const next = cloneMainRibbonEntries(activeEntries);
      const defaultSub =
        meta.defaultSize === 'large' &&
        meta.defaultSubItemId &&
        canBeMainRibbonSubItem(meta.defaultSubItemId) &&
        !usedItemIdSet.has(meta.defaultSubItemId)
          ? meta.defaultSubItemId
          : undefined;
      const newEntry: MainRibbonEntry = defaultSub
        ? { type: 'item', id: meta.id, size: meta.defaultSize, subItemId: defaultSub }
        : { type: 'item', id: meta.id, size: meta.defaultSize };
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
    [activeEntries, usedItemIdSet, commitModeEntries, selectedIndex]
  );

  const handleInsertDividerAt = useCallback(
    (insertAt: number) => {
      const next = cloneMainRibbonEntries(activeEntries);
      const clampedIdx = Math.max(0, Math.min(next.length, insertAt));
      next.splice(clampedIdx, 0, { type: 'divider' });
      commitModeEntries(next);
      setSelectedIndex(clampedIdx);
      requestAnimationFrame(() => {
        rowRefs.current.get(clampedIdx)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
    },
    [activeEntries, commitModeEntries]
  );

  const handleAddDivider = useCallback(() => {
    const next = activeEntries;
    let insertAt: number | null = null;

    if (selectedIndex !== null && selectedIndex >= 0 && selectedIndex < next.length) {
      insertAt = selectedIndex + 1;
    }

    if (insertAt === null) {
      for (let i = next.length - 1; i >= 1; i--) {
        if (next[i].type === 'item' && next[i - 1].type === 'item') {
          insertAt = i;
          break;
        }
      }
    }

    handleInsertDividerAt(insertAt ?? next.length);
  }, [activeEntries, selectedIndex, handleInsertDividerAt]);

  const handleRemoveAt = useCallback(
    (index: number) => {
      if (index < 0 || index >= activeEntries.length) return;
      const next = cloneMainRibbonEntries(activeEntries);
      next.splice(index, 1);
      commitModeEntries(next);
      setSelectedIndex((prev) => {
        if (prev === null) return null;
        if (prev === index) return next.length > 0 ? Math.min(index, next.length - 1) : null;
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
      if (nextSize === 'large') {
        next[index] = { type: 'item', id: target.id, size: 'large' };
      } else {
        // Switching from large -> medium/icon clears subItemId so the sub-item returns to Available Items
        next[index] = { type: 'item', id: target.id, size: nextSize };
      }
      commitModeEntries(next);
    },
    [activeEntries, commitModeEntries]
  );

  const handleChangeSubItem = useCallback(
    (index: number, nextSubId: MainRibbonItemId | null) => {
      const target = activeEntries[index];
      if (!target || target.type !== 'item' || target.size !== 'large') return;
      if ((target.subItemId ?? null) === nextSubId) return;
      if (nextSubId !== null) {
        if (
          !canBeMainRibbonSubItem(nextSubId) ||
          nextSubId === target.id ||
          (usedItemIdSet.has(nextSubId) && target.subItemId !== nextSubId)
        ) {
          return;
        }
      }
      const next = cloneMainRibbonEntries(activeEntries);
      next[index] = nextSubId
        ? { type: 'item', id: target.id, size: 'large', subItemId: nextSubId }
        : { type: 'item', id: target.id, size: 'large' };
      commitModeEntries(next);
    },
    [activeEntries, commitModeEntries, usedItemIdSet]
  );

  const handleJumpToPreviewItem = useCallback(
    (id: MainRibbonItemId) => {
      const idx = activeEntries.findIndex(
        (e) => e.type === 'item' && (e.id === id || e.subItemId === id)
      );
      if (idx >= 0) {
        setSelectedIndex(idx);
        rowRefs.current.get(idx)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    },
    [activeEntries]
  );

  const showDividerInAvailable = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      'divider'.includes(q) ||
      'separator'.includes(q) ||
      'spacer'.includes(q) ||
      'line'.includes(q)
    );
  }, [searchQuery]);

  const groupedAvailableItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const available = MAIN_RIBBON_ITEM_LIST.filter((meta) => {
      if (usedItemIdSet.has(meta.id)) return false;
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
  }, [usedItemIdSet, searchQuery]);

  const totalAvailableToolCount = useMemo(
    () => MAIN_RIBBON_ITEM_LIST.length - usedItemIdSet.size,
    [usedItemIdSet.size]
  );

  const dividerCount = useMemo(
    () => activeEntries.filter((e) => e.type === 'divider').length,
    [activeEntries]
  );

  const selectedEntryId = useMemo<MainRibbonItemId | null>(() => {
    if (selectedIndex === null) return null;
    const entry = activeEntries[selectedIndex];
    return entry && entry.type === 'item' ? entry.id : null;
  }, [activeEntries, selectedIndex]);

  const getEligibleSubItemGroups = useCallback(
    (entry: MainRibbonItemEntry) => {
      const eligible = MAIN_RIBBON_ITEM_LIST.filter((meta) => {
        if (!canBeMainRibbonSubItem(meta.id)) return false;
        if (meta.id === entry.id) return false;
        if (entry.subItemId === meta.id) return true;
        return !usedItemIdSet.has(meta.id);
      });
      return MAIN_RIBBON_CATEGORIES.map((category) => ({
        category,
        items: eligible.filter((item) => item.category === category),
      })).filter((group) => group.items.length > 0);
    },
    [usedItemIdSet]
  );

  const handleRowContextMenu = (index: number, e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setSelectedIndex(index);
    const menuWidth = 184;
    const menuHeight = 114;
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuWidth - 8));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuHeight - 8));
    setRowContextMenu({ index, x, y });
  };

  const handleRowDragStart = (index: number, e: React.DragEvent<HTMLDivElement>) => {
    setRowContextMenu(null);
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

  const renderPreviewLargeTile = (entry: MainRibbonItemEntry) => {
    const meta = MAIN_RIBBON_ITEM_REGISTRY[entry.id];
    const isSelected = selectedEntryId === entry.id;
    const isContextual = meta.visibility === 'when-has-form-fields';
    const label = getPreviewShortLabel(entry.id, 'large');
    const subId = entry.subItemId && entry.subItemId !== 'quick-tag' ? entry.subItemId : null;
    const subMeta = subId ? MAIN_RIBBON_ITEM_REGISTRY[subId] : null;

    if (subId && subMeta) {
      const subLabel = getPreviewShortLabel(subId, 'sub');
      const subContextual = subMeta.visibility === 'when-has-form-fields';
      return (
        <button
          type="button"
          onClick={() => handleJumpToPreviewItem(entry.id)}
          title={`${meta.label} (Large) + ${subMeta.label} sub-button — click to select`}
          className={`flex flex-col items-stretch justify-between h-[64px] min-w-[66px] rounded border overflow-hidden transition-colors shrink-0 ${
            isSelected
              ? 'border-blue-500 bg-blue-50 text-blue-700 ring-1 ring-blue-300'
              : isContextual
              ? 'border-dashed border-amber-300 bg-amber-50/70 text-amber-800 hover:bg-amber-50'
              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          <div className="flex flex-col items-center justify-center flex-[2] px-1.5 leading-none">
            {renderItemIcon(entry.id, 'w-4 h-4')}
            <span className="inline-flex items-center gap-0.5 text-[9.5px] font-semibold mt-0.5 whitespace-nowrap">
              <span>{label}</span>
              {itemHasChevron(entry.id) && <ChevronDown className="w-2 h-2 shrink-0 opacity-65" />}
            </span>
          </div>
          <div
            className={`flex-1 border-t px-1 flex items-center justify-center gap-0.5 text-[8.5px] font-medium leading-none whitespace-nowrap ${
              isSelected
                ? 'border-blue-200 bg-blue-100/70 text-blue-700'
                : subContextual
                ? 'border-amber-200 bg-amber-50/90 text-amber-800'
                : 'border-slate-200 bg-slate-50/90 text-slate-600'
            }`}
          >
            <span className="truncate max-w-[68px]">{subLabel}</span>
            {itemHasChevron(subId) && <ChevronDown className="w-2 h-2 shrink-0 opacity-70" />}
          </div>
        </button>
      );
    }

    return (
      <button
        type="button"
        onClick={() => handleJumpToPreviewItem(entry.id)}
        title={`${meta.label} (Large${isContextual ? ' · Contextual' : ''} — click to select)`}
        className={`relative flex flex-col items-center justify-center h-[64px] min-w-[54px] px-2 rounded border transition-colors shrink-0 ${
          isSelected
            ? 'border-blue-500 bg-blue-50 text-blue-700 ring-1 ring-blue-300'
            : isContextual
            ? 'border-dashed border-amber-300 bg-amber-50/70 text-amber-800 hover:bg-amber-50'
            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
        }`}
      >
        {renderItemIcon(entry.id, 'w-4 h-4')}
        <span className="inline-flex items-center gap-0.5 text-[9.5px] font-semibold mt-1 leading-[1.08] text-center whitespace-nowrap">
          <span>{label}</span>
          {itemHasChevron(entry.id) && <ChevronDown className="w-2 h-2 shrink-0 opacity-65" />}
        </span>
      </button>
    );
  };

  const renderPreviewMediumButton = (id: MainRibbonItemId) => {
    const meta = MAIN_RIBBON_ITEM_REGISTRY[id];
    const isSelected = selectedEntryId === id;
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

    const showChevron = itemHasChevron(id);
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
    const isSelected = selectedEntryId === id;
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

  const resetButtonLabel =
    editingMode === 'blueprint' ? 'Reset Blueprint Layout' : 'Reset Default Layout';

  return (
    <>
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
                      setRowContextMenu(null);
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
                      setRowContextMenu(null);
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
                    Live Preview — {editingMode === 'blueprint' ? 'Blueprint' : 'Default'} Home
                    Ribbon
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
                            <div
                              key={`preview-large-${col.entry.id}-${col.entry.subItemId ?? 'none'}`}
                              className="shrink-0"
                            >
                              {renderPreviewLargeTile(col.entry)}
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
                        Available Items ({totalAvailableToolCount})
                      </span>
                      <span className="text-[10.5px] text-slate-400">
                        Divider is always reusable
                      </span>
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
                    {/* Always-available Divider item pinned at the top of Available Items */}
                    {showDividerInAvailable && (
                      <div className="space-y-1.5">
                        <div className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 px-1">
                          Layout
                        </div>
                        <div className="flex items-start justify-between gap-2 p-2 rounded-md border border-dashed border-slate-300 bg-white hover:border-slate-400 transition-colors">
                          <div className="flex items-start gap-2 min-w-0">
                            <span className="mt-0.5 p-1 rounded bg-slate-100 text-slate-700 shrink-0">
                              <VerticalDividerIcon className="w-3.5 h-3.5" />
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-xs font-semibold text-slate-900">
                                  Divider
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[9.5px] font-medium text-slate-600 leading-none">
                                  Reusable
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-500 leading-snug mt-0.5">
                                Vertical separator line between ribbon groups. Add as many as you
                                need.
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={handleAddDivider}
                            className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded bg-blue-600 text-white text-[11px] font-medium hover:bg-blue-700 transition-colors"
                            title="Add a Divider to the Home ribbon"
                          >
                            <Plus className="w-3 h-3" />
                            <span>Add</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {groupedAvailableItems.length === 0 ? (
                      !showDividerInAvailable ? (
                        <div className="text-center py-8 px-4 text-xs text-slate-500">
                          No available items match your search.
                        </div>
                      ) : totalAvailableToolCount === 0 ? (
                        <div className="text-center py-4 px-4 text-xs text-slate-500">
                          All tools are currently placed on the Home ribbon.
                        </div>
                      ) : null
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
                      Current Ribbon Order ({usedItemIdSet.size} tools
                      {dividerCount > 0 ? `, ${dividerCount} dividers` : ''})
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Drag, use arrows, or right-click rows
                    </div>
                  </div>

                  <div
                    className="flex-1 min-h-0 overflow-y-auto p-3 space-y-1"
                    onScroll={() => {
                      if (rowContextMenu) setRowContextMenu(null);
                    }}
                  >
                    {activeEntries.length === 0 ? (
                      <div className="text-center py-10 px-4 text-xs text-slate-500 border border-dashed border-slate-200 rounded-md">
                        Your Home ribbon is empty. Add tools from the left panel or click{' '}
                        <span className="font-semibold text-slate-700">{resetButtonLabel}</span>.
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
                              onContextMenu={(e) => handleRowContextMenu(idx, e)}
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
                                <VerticalDividerIcon className="w-3.5 h-3.5 text-slate-500 shrink-0" />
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
                        const isLarge = entry.size === 'large';
                        const subGroups = isLarge ? getEligibleSubItemGroups(entry) : [];

                        return (
                          <div
                            key={`item-${entry.id}`}
                            ref={(el) => {
                              if (el) rowRefs.current.set(idx, el);
                              else rowRefs.current.delete(idx);
                            }}
                            draggable
                            onClick={() => setSelectedIndex(idx)}
                            onContextMenu={(e) => handleRowContextMenu(idx, e)}
                            onDragStart={(e) => handleRowDragStart(idx, e)}
                            onDragOver={(e) => handleRowDragOver(idx, e)}
                            onDrop={(e) => handleRowDrop(idx, e)}
                            onDragEnd={handleRowDragEnd}
                            className={`relative flex flex-col gap-1.5 px-2 py-1.5 rounded-md border transition-colors select-none cursor-grab active:cursor-grabbing ${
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

                            <div className="flex items-center justify-between gap-2">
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

                            {/* Compact Sub-button selector for any Large item */}
                            {isLarge && (
                              <div
                                onClick={(e) => e.stopPropagation()}
                                onMouseDown={(e) => e.stopPropagation()}
                                className="flex items-center gap-2 pl-7 pr-1 pt-1 border-t border-slate-100"
                              >
                                <label
                                  htmlFor={`ribbon-sub-item-${entry.id}`}
                                  className="text-[11px] font-medium text-slate-500 shrink-0"
                                >
                                  Sub-button:
                                </label>
                                <select
                                  id={`ribbon-sub-item-${entry.id}`}
                                  value={entry.subItemId ?? ''}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    handleChangeSubItem(
                                      idx,
                                      val === '' ? null : (val as MainRibbonItemId)
                                    );
                                  }}
                                  className="flex-1 min-w-0 max-w-[230px] h-6 px-2 rounded border border-slate-300 bg-white text-[11px] font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 cursor-pointer"
                                >
                                  <option value="">None (Full-height Large button)</option>
                                  {subGroups.map(({ category, items }) => (
                                    <optgroup key={category} label={category}>
                                      {items.map((subMeta) => (
                                        <option key={subMeta.id} value={subMeta.id}>
                                          {subMeta.label}
                                          {subMeta.visibility === 'when-has-form-fields'
                                            ? ' (Contextual)'
                                            : ''}
                                        </option>
                                      ))}
                                    </optgroup>
                                  ))}
                                </select>
                                {entry.subItemId && (
                                  <button
                                    type="button"
                                    onClick={() => handleChangeSubItem(idx, null)}
                                    title="Clear sub-button and return it to Available Items"
                                    className="text-[10.5px] font-medium text-slate-500 hover:text-slate-800 px-1.5 py-0.5 rounded hover:bg-slate-100 transition-colors shrink-0"
                                  >
                                    Clear
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>

              {/* Footer */}
              <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-2.5 border-t border-slate-200 bg-slate-50">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!isModeCustomized}
                    onClick={handleResetCurrentMode}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-45 disabled:pointer-events-none transition-colors"
                    title={`Reset ${editingMode === 'blueprint' ? 'Blueprint' : 'Default'} Home ribbon to factory layout`}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{resetButtonLabel}</span>
                  </button>

                  <div
                    role="group"
                    aria-label="Ribbon layout undo and redo"
                    className="inline-flex items-center rounded-md border border-slate-300 bg-white overflow-hidden divide-x divide-slate-200"
                  >
                    <button
                      type="button"
                      disabled={undoStack.length === 0}
                      onClick={handleUndo}
                      title={
                        undoStack.length > 0
                          ? `Undo ribbon change (Ctrl+Z) · ${undoStack.length} available`
                          : 'Undo ribbon change (Ctrl+Z)'
                      }
                      aria-label="Undo ribbon change"
                      className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-40 disabled:pointer-events-none transition-colors"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={redoStack.length === 0}
                      onClick={handleRedo}
                      title={
                        redoStack.length > 0
                          ? `Redo ribbon change (Ctrl+Y) · ${redoStack.length} available`
                          : 'Redo ribbon change (Ctrl+Y)'
                      }
                      aria-label="Redo ribbon change"
                      className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-40 disabled:pointer-events-none transition-colors"
                    >
                      <Redo2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <span className="text-[11px] text-slate-500 hidden sm:inline">
                  Changes save immediately for{' '}
                  {editingMode === 'blueprint' ? 'Blueprint' : 'Default'} mode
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

      {/* Right-click context menu for Current Ribbon Order rows */}
      <OverlayPortal id="customize-ribbon-row-context-menu" open={Boolean(rowContextMenu)}>
        {({ zIndex, bringToFront }) =>
          rowContextMenu && (
            <div
              ref={rowContextMenuRef}
              role="menu"
              onPointerDownCapture={bringToFront}
              onContextMenu={(e) => e.preventDefault()}
              style={{
                top: rowContextMenu.y,
                left: rowContextMenu.x,
                zIndex,
              }}
              className="fixed min-w-[180px] py-1 rounded-md border border-slate-200 bg-white shadow-xl ring-1 ring-slate-900/10 text-xs text-slate-800 select-none"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const targetIdx = rowContextMenu.index;
                  setRowContextMenu(null);
                  handleInsertDividerAt(targetIdx);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-blue-50 hover:text-blue-700 transition-colors"
              >
                <VerticalDividerIcon className="w-3.5 h-3.5 shrink-0" />
                <span>Add Divider Above</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const targetIdx = rowContextMenu.index;
                  setRowContextMenu(null);
                  handleInsertDividerAt(targetIdx + 1);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 text-left hover:bg-blue-50 hover:text-blue-700 transition-colors"
              >
                <VerticalDividerIcon className="w-3.5 h-3.5 shrink-0" />
                <span>Add Divider Below</span>
              </button>
              <div className="my-1 border-t border-slate-200" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const targetIdx = rowContextMenu.index;
                  setRowContextMenu(null);
                  handleRemoveAt(targetIdx);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 text-left text-red-600 hover:bg-red-50 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                <span>Remove</span>
              </button>
            </div>
          )
        }
      </OverlayPortal>
    </>
  );
};
