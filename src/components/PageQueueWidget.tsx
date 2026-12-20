import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  FileOutput,
  FileText,
  FolderPlus,
  GripHorizontal,
  Keyboard,
  Minus,
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  RotateCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { PageQueue } from '../types/pdf';
import {
  buildQueueArtifactName,
  createEmptyQueueFolder,
  formatPageRange,
  normalizeQueuePages,
  saveEmptyQueueTextFile,
} from '../utils/pageQueues';
import { parsePageRange } from '../utils/pdfOperations';
import {
  DEFAULT_PAGE_QUEUE_HOTKEYS,
  normalizePageQueueHotkey,
} from '../utils/settingsPersistence';
import { OverlayPortal } from '../utils/uiStacking';
import { BOTTOM_VIEWPORT_MARGIN_PX } from '../utils/uiSnapRegistry';
import { ModalResizeHandles, useModalResize } from '../hooks/useModalResize';
import { useUiPanelSnap } from '../hooks/useUiPanelSnap';

interface PageQueueWidgetProps {
  open: boolean;
  queues: PageQueue[];
  activeQueue: PageQueue | null;
  currentPage: number;
  numPages: number;
  isBusy: boolean;
  autoAddOnScroll: boolean;
  autoAddAnchorPage: number | null;
  lastAutoAddSkippedPage: number | null;
  lastQueuedPage: number | null;
  hotkeys: string[];
  isSearchOpen: boolean;
  searchMatchingPages: number[];
  onClose: () => void;
  onSelectQueue: (queueId: string) => void;
  onCreateQueue: (name: string) => void;
  onRenameQueue: (queueId: string, nextName: string) => void;
  onDeleteQueue: (queueId: string) => void;
  onToggleCurrentPage: () => void;
  onAddPages: (pages: number[]) => void;
  onSetQueuePages: (queueId: string, pages: number[]) => void;
  onClearActiveQueue: () => void;
  onToggleAutoAddOnScroll: () => void;
  onDismissAutoAddSkipHint: () => void;
  onUpdateHotkeys: (keys: string[]) => void;
  onPrintQueuedPages: (pages: number[], queueName: string) => void;
  onExtractQueuedPages: (pages: number[], destination: 'new-tab' | 'export') => void;
  onRotateQueuedPages: (pages: number[], deltaDeg: number) => void;
  onDeleteQueuedPages: (pages: number[], queueName: string) => void;
  onToast: (message: string) => void;
}

function formatHotkeyDisplay(key: string): string {
  if (key === 'Enter') return 'Enter';
  if (key === 'Space' || key === ' ') return 'Space';
  if (key.length === 1) return key.toUpperCase();
  return key;
}

const WIDGET_WIDTH = 332;

export const PageQueueWidget: React.FC<PageQueueWidgetProps> = ({
  open,
  queues,
  activeQueue,
  currentPage,
  numPages,
  isBusy,
  autoAddOnScroll,
  autoAddAnchorPage,
  lastAutoAddSkippedPage,
  lastQueuedPage,
  hotkeys,
  isSearchOpen,
  searchMatchingPages,
  onClose,
  onSelectQueue,
  onCreateQueue,
  onRenameQueue,
  onDeleteQueue,
  onToggleCurrentPage,
  onAddPages,
  onSetQueuePages,
  onClearActiveQueue,
  onToggleAutoAddOnScroll,
  onDismissAutoAddSkipHint,
  onUpdateHotkeys,
  onPrintQueuedPages,
  onExtractQueuedPages,
  onRotateQueuedPages,
  onDeleteQueuedPages,
  onToast,
}) => {
  const widgetRef = useRef<HTMLDivElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const extractWrapRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const [isCollapsed, setIsCollapsed] = useState(false);

  const {
    renderedPos,
    setRenderedPos,
    touchingEdges,
    flatCorners,
    beginDrag,
    applyDrag,
    endDrag,
    commitCurrentAnchor,
  } = useUiPanelSnap({
    id: 'page-queue-widget',
    enabled: open,
    panelRef: widgetRef,
    isModalWithBackdrop: false,
    defaultSize: { width: WIDGET_WIDTH, height: 380 },
    defaultPosition: () => {
      const winH = typeof window !== 'undefined' ? window.innerHeight : 800;
      return {
        x: 16,
        y: Math.max(84, winH - 430),
      };
    },
  });

  const position = renderedPos ?? {
    x: 16,
    y: Math.max(84, (typeof window !== 'undefined' ? window.innerHeight : 800) - 430),
  };

  const {
    size: queueSize,
    handleResizePointerDown,
    resetSize,
  } = useModalResize({
    id: 'page-queue-widget',
    panelRef: widgetRef,
    open,
    disabled: isCollapsed,
    position,
    setPosition: (nextPos) => setRenderedPos(nextPos),
    defaultSize: { width: WIDGET_WIDTH, height: 380 },
    initialAutoHeight: true,
    enableBottomDockRule: false,
    minWidth: 280,
    minHeight: 220,
    commitCurrentAnchor,
  });
  const [hotkeysOpen, setHotkeysOpen] = useState(false);
  const [isCapturingKey, setIsCapturingKey] = useState(false);
  const [extractMenuOpen, setExtractMenuOpen] = useState(false);
  const [formMode, setFormMode] = useState<'none' | 'create' | 'rename'>('none');
  const [nameDraft, setNameDraft] = useState('');
  const [rangeDraft, setRangeDraft] = useState(() =>
    activeQueue ? formatPageRange(activeQueue.pages) : ''
  );
  const isRangeFocusedRef = useRef(false);
  const skipNextRangeBlurRef = useRef(false);

  const showCreateForm = queues.length === 0 || formMode === 'create';
  const showRenameForm = queues.length > 0 && formMode === 'rename' && Boolean(activeQueue);

  // Auto-focus queue name input whenever entering create/rename flow or opening with 0 queues
  useEffect(() => {
    if (!open || isCollapsed) return;
    if (showCreateForm || showRenameForm) {
      const id = window.requestAnimationFrame(() => {
        nameInputRef.current?.focus();
        if (showRenameForm) {
          nameInputRef.current?.select();
        }
      });
      return () => window.cancelAnimationFrame(id);
    }
  }, [open, isCollapsed, showCreateForm, showRenameForm]);

  // Reset transient inner UI when widget closes
  useEffect(() => {
    if (!open) {
      setIsCapturingKey(false);
      setExtractMenuOpen(false);
      setFormMode('none');
      setNameDraft('');
    }
  }, [open]);

  // Close Extract popover on outside click
  useEffect(() => {
    if (!extractMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (extractWrapRef.current && target && extractWrapRef.current.contains(target)) return;
      setExtractMenuOpen(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    return () => window.removeEventListener('mousedown', onMouseDown);
  }, [extractMenuOpen]);

  // Capture a new toggle hotkey while "+ Add Key" listening mode is active
  useEffect(() => {
    if (!open || !isCapturingKey) return;
    const onCaptureKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (e.key === 'Escape') {
        setIsCapturingKey(false);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }
      const normalized = normalizePageQueueHotkey(e.key);
      if (!normalized) return;
      const exists = hotkeys.some((k) => k.toLowerCase() === normalized.toLowerCase());
      if (!exists) {
        onUpdateHotkeys([...hotkeys, normalized]);
      }
      setIsCapturingKey(false);
    };
    window.addEventListener('keydown', onCaptureKey, { capture: true });
    return () => window.removeEventListener('keydown', onCaptureKey, { capture: true });
  }, [open, isCapturingKey, hotkeys, onUpdateHotkeys]);

  // Handle Escape for inner popovers/inputs without ever closing Page Queue Mode
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (isCapturingKey) {
        e.preventDefault();
        e.stopPropagation();
        setIsCapturingKey(false);
        return;
      }
      if (extractMenuOpen) {
        e.preventDefault();
        e.stopPropagation();
        setExtractMenuOpen(false);
        return;
      }
      if (hotkeysOpen) {
        e.preventDefault();
        e.stopPropagation();
        setHotkeysOpen(false);
        return;
      }
      if (formMode === 'rename' || (formMode === 'create' && queues.length > 0)) {
        e.preventDefault();
        e.stopPropagation();
        setFormMode('none');
        setNameDraft('');
        return;
      }
      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl && widgetRef.current?.contains(activeEl)) {
        e.preventDefault();
        e.stopPropagation();
        activeEl.blur();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, isCapturingKey, extractMenuOpen, hotkeysOpen, formMode, queues.length]);

  const activePageSet = useMemo(
    () => new Set(activeQueue?.pages || []),
    [activeQueue]
  );

  const isCurrentPageQueued = activeQueue ? activePageSet.has(currentPage) : false;

  const smartRange = useMemo(() => {
    if (
      !activeQueue ||
      autoAddOnScroll ||
      lastQueuedPage === null ||
      lastQueuedPage === currentPage ||
      numPages <= 0
    ) {
      return null;
    }
    const minP = Math.max(1, Math.min(lastQueuedPage, currentPage));
    const maxP = Math.min(numPages, Math.max(lastQueuedPage, currentPage));
    let hasMissing = false;
    for (let p = minP; p <= maxP; p++) {
      if (!activePageSet.has(p)) {
        hasMissing = true;
        break;
      }
    }
    if (!hasMissing) return null;
    return { min: minP, max: maxP };
  }, [activeQueue, autoAddOnScroll, lastQueuedPage, currentPage, numPages, activePageSet]);

  const compactRange = activeQueue ? formatPageRange(activeQueue.pages) : '';
  const queuedCount = activeQueue?.pages.length ?? 0;
  const hasQueuedPages = queuedCount > 0;
  const canDeleteQueuedPages = hasQueuedPages && queuedCount < numPages && !isBusy;

  // Keep editable range input synced when pages are added/removed or active queue changes (while not actively editing)
  useEffect(() => {
    if (!isRangeFocusedRef.current) {
      setRangeDraft(compactRange);
    }
  }, [activeQueue?.id, compactRange]);

  const commitRangeDraft = () => {
    if (!activeQueue) return;
    const trimmed = rangeDraft.trim();
    if (!trimmed) {
      if (activeQueue.pages.length > 0) {
        onSetQueuePages(activeQueue.id, []);
      }
      setRangeDraft('');
      return;
    }
    const maxP = numPages > 0 ? numPages : Number.MAX_SAFE_INTEGER;
    const parsed = normalizeQueuePages(
      parsePageRange(trimmed, maxP),
      numPages > 0 ? numPages : undefined
    );
    if (parsed.length > 0) {
      onSetQueuePages(activeQueue.id, parsed);
      setRangeDraft(formatPageRange(parsed));
    } else {
      setRangeDraft(compactRange);
    }
  };

  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = widgetRef.current?.getBoundingClientRect();
    const origX = rect ? rect.left : position.x;
    const origY = rect ? rect.top : position.y;
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX,
      origY,
    };
    beginDrag(origX, origY);
  };

  const handleHeaderPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    applyDrag(dragRef.current.origX + dx, dragRef.current.origY + dy, e.ctrlKey);
  };

  const handleHeaderPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      dragRef.current = null;
      endDrag();
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const handleSubmitNameForm = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = nameDraft.trim();
    if (!trimmed) {
      nameInputRef.current?.focus();
      return;
    }
    if (showRenameForm && activeQueue) {
      onRenameQueue(activeQueue.id, trimmed);
    } else {
      onCreateQueue(trimmed);
    }
    setFormMode('none');
    setNameDraft('');
  };

  const handleCopyRange = async () => {
    if (!compactRange) return;
    try {
      await navigator.clipboard.writeText(compactRange);
      onToast(`Copied page range: ${compactRange}`);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = compactRange;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        onToast(`Copied page range: ${compactRange}`);
      } catch {
        onToast('Could not copy page range to clipboard.');
      } finally {
        document.body.removeChild(ta);
      }
    }
  };

  const handleSaveTextFile = async () => {
    if (!activeQueue || !hasQueuedPages) return;
    const fileLabel = `${buildQueueArtifactName(activeQueue.name, activeQueue.pages)}.txt`;
    const status = await saveEmptyQueueTextFile(activeQueue.name, activeQueue.pages);
    if (status === 'saved') {
      onToast(`Saved empty file "${fileLabel}"`);
    } else if (status === 'downloaded') {
      onToast(`Downloaded empty file "${fileLabel}"`);
    }
  };

  const handleCreateFolder = async () => {
    if (!activeQueue || !hasQueuedPages) return;
    const result = await createEmptyQueueFolder(activeQueue.name, activeQueue.pages);
    if (result.status === 'created') {
      onToast(`Created folder "${result.folderName}"`);
    } else if (result.status === 'unsupported') {
      try {
        await navigator.clipboard.writeText(result.folderName);
        onToast(`Folder picker unavailable here — copied folder name "${result.folderName}"`);
      } catch {
        onToast(`Folder picker unavailable in this browser/frame ("${result.folderName}")`);
      }
    }
  };

  return (
    <OverlayPortal id="page-queue-widget" open={open}>
      {({ zIndex, bringToFront }) => (
        <div
          ref={widgetRef}
          data-page-queue-widget="true"
          data-overlay-floating="true"
          onPointerDownCapture={bringToFront}
          style={{
            left: position.x,
            top: position.y,
            width: queueSize.width,
            ...(!isCollapsed && queueSize.height !== null ? { height: queueSize.height } : {}),
            maxHeight: Math.max(
              180,
              (typeof window !== 'undefined' ? window.innerHeight : 800) -
                Math.max(0, position.y) -
                BOTTOM_VIEWPORT_MARGIN_PX
            ),
            zIndex,
          }}
          className="fixed max-w-[calc(100vw-16px)] flex flex-col select-none pointer-events-auto"
        >
          {/* Draggable Header */}
          <div
            onPointerDown={handleHeaderPointerDown}
            onPointerMove={handleHeaderPointerMove}
            onPointerUp={handleHeaderPointerUp}
            onPointerCancel={handleHeaderPointerUp}
            title="Drag to move Page Queue widget"
            style={{
              ...(flatCorners.tl ? { borderTopLeftRadius: 0 } : {}),
              ...(flatCorners.tr ? { borderTopRightRadius: 0 } : {}),
              ...(isCollapsed && flatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
              ...(isCollapsed && flatCorners.br ? { borderBottomRightRadius: 0 } : {}),
            }}
            className={`shrink-0 flex items-start justify-between gap-2 px-2.5 py-1.5 bg-slate-900 text-white border border-slate-700 shadow-lg cursor-grab active:cursor-grabbing ${
              isCollapsed ? 'rounded-lg' : 'rounded-t-lg'
            }`}
          >
            <div className="flex items-start gap-1.5 min-w-0">
              <GripHorizontal className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-semibold tracking-tight text-white">
                    Page Queue
                  </span>
                  {activeQueue && (
                    <span className="text-[10px] font-semibold px-1.5 py-px rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/40 tabular-nums truncate max-w-[130px]">
                      {activeQueue.name} · {queuedCount}
                    </span>
                  )}
                </div>
                {!isCollapsed && (
                  <p className="text-[10px] text-slate-300/85 leading-tight mt-0.5">
                    Counts pages — useful for printing, extracting, deleting, rotating...
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0 pt-0.5">
              <button
                type="button"
                data-search-target="page-queue-hotkeys-btn"
                onClick={() => {
                  if (isCollapsed) setIsCollapsed(false);
                  setHotkeysOpen((v) => !v);
                  setIsCapturingKey(false);
                }}
                title="Customize toggle hotkeys"
                aria-label="Customize toggle hotkeys"
                aria-pressed={hotkeysOpen}
                className={`p-1 rounded border transition-colors ${
                  hotkeysOpen
                    ? 'bg-blue-600 text-white border-blue-500'
                    : 'bg-slate-800 text-slate-300 border-slate-600 hover:text-white hover:bg-slate-700'
                }`}
              >
                <Keyboard className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setIsCollapsed((v) => !v)}
                title={isCollapsed ? 'Expand Page Queue widget' : 'Collapse Page Queue widget'}
                aria-label={isCollapsed ? 'Expand Page Queue widget' : 'Collapse Page Queue widget'}
                aria-pressed={isCollapsed}
                className={`p-1 rounded transition-colors ${
                  isCollapsed
                    ? 'bg-slate-700 text-white hover:bg-slate-600'
                    : 'text-slate-300 hover:text-white hover:bg-slate-700'
                }`}
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onClose}
                title="Turn off Page Queue Mode"
                aria-label="Close Page Queue Mode"
                className="p-1 text-slate-300 hover:text-white rounded hover:bg-slate-700 transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {!isCollapsed && (
            <div
              style={{
                ...(flatCorners.bl ? { borderBottomLeftRadius: 0 } : {}),
                ...(flatCorners.br ? { borderBottomRightRadius: 0 } : {}),
              }}
              className="flex-1 min-h-0 overflow-y-auto bg-white border-x border-b border-slate-300 rounded-b-lg shadow-2xl p-2.5 space-y-2.5 text-xs text-slate-800"
            >
              {/* Customizable Hotkeys Section */}
              {hotkeysOpen && (
                <div className="rounded-md border border-slate-200 bg-slate-50 p-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-700">
                      Toggle Current Page Hotkeys
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setIsCapturingKey(false);
                        onUpdateHotkeys([...DEFAULT_PAGE_QUEUE_HOTKEYS]);
                      }}
                      className="text-[10px] font-medium text-blue-600 hover:text-blue-800 hover:underline"
                    >
                      Reset defaults
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {hotkeys.map((key) => (
                      <span
                        key={key}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white border border-slate-300 text-[11px] font-mono font-semibold text-slate-700 shadow-2xs"
                      >
                        <span>{formatHotkeyDisplay(key)}</span>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateHotkeys(hotkeys.filter((k) => k !== key))
                          }
                          title={`Remove ${formatHotkeyDisplay(key)} hotkey`}
                          aria-label={`Remove ${formatHotkeyDisplay(key)} hotkey`}
                          className="text-slate-400 hover:text-rose-600 transition-colors"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                    <button
                      type="button"
                      onClick={() => setIsCapturingKey((v) => !v)}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-medium transition-colors ${
                        isCapturingKey
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-slate-700 border-slate-300 hover:border-blue-400 hover:text-blue-700'
                      }`}
                    >
                      {isCapturingKey ? (
                        <span>Press any key… (Esc to cancel)</span>
                      ) : (
                        <>
                          <Plus className="w-3 h-3" />
                          <span>Add Key</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {/* Immediate Naming Flow (Create or Rename) */}
              {showCreateForm || showRenameForm ? (
                <form
                  onSubmit={handleSubmitNameForm}
                  className="rounded-md border border-slate-200 bg-slate-50/90 p-2.5 space-y-2"
                >
                  <div className="space-y-1">
                    <label
                      htmlFor="page-queue-name-input"
                      className="block text-[11px] font-semibold text-slate-700"
                    >
                      Queue Name:
                    </label>
                    <input
                      ref={nameInputRef}
                      id="page-queue-name-input"
                      type="text"
                      value={nameDraft}
                      onChange={(e) => setNameDraft(e.target.value)}
                      placeholder="Who is this for?"
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500 select-text"
                    />
                  </div>
                  <div className="flex items-center justify-end gap-1.5">
                    {queues.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setFormMode('none');
                          setNameDraft('');
                        }}
                        className="px-2.5 py-1 text-[11px] font-medium text-slate-600 bg-white border border-slate-300 rounded hover:bg-slate-100 transition-colors"
                      >
                        Cancel
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={!nameDraft.trim()}
                      className="px-3 py-1 text-[11px] font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      {showRenameForm ? 'Save Name' : 'Create'}
                    </button>
                  </div>
                </form>
              ) : (
                /* Queue Switcher Bar */
                <div className="flex items-center gap-1">
                  <select
                    aria-label="Select Page Queue"
                    value={activeQueue?.id || ''}
                    onChange={(e) => onSelectQueue(e.target.value)}
                    className="flex-1 min-w-0 h-7 px-2 text-xs font-medium bg-slate-50 border border-slate-300 rounded-md text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500"
                  >
                    {queues.map((q) => (
                      <option key={q.id} value={q.id}>
                        {q.name} ({q.pages.length})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      setNameDraft('');
                      setFormMode('create');
                    }}
                    title="Create a new queue"
                    className="h-7 px-2 inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-medium text-slate-700 shrink-0 transition-colors"
                  >
                    <Plus className="w-3 h-3" />
                    <span>New</span>
                  </button>
                  {activeQueue && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setNameDraft(activeQueue.name);
                          setFormMode('rename');
                        }}
                        title={`Rename "${activeQueue.name}"`}
                        aria-label={`Rename ${activeQueue.name}`}
                        className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-600 hover:text-slate-900 shrink-0 transition-colors"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteQueue(activeQueue.id)}
                        title={`Delete queue "${activeQueue.name}"`}
                        aria-label={`Delete queue ${activeQueue.name}`}
                        className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-slate-300 bg-white hover:bg-rose-50 text-slate-500 hover:text-rose-600 hover:border-rose-300 shrink-0 transition-colors"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </>
                  )}
                </div>
              )}

              {/* Active Queue Controls */}
              {activeQueue && !showCreateForm && (
                <>
                  {/* Prominent Primary Current-Page Toggle Button */}
                  <button
                    type="button"
                    disabled={numPages <= 0}
                    onClick={onToggleCurrentPage}
                    className={`w-full px-3 py-2.5 rounded-lg border text-left transition-colors flex items-center justify-between gap-2 disabled:opacity-45 ${
                      isCurrentPageQueued
                        ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700 shadow-xs'
                        : 'bg-rose-50 hover:bg-rose-100 text-rose-900 border-rose-300'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-[13px] font-bold leading-tight flex items-center gap-1.5">
                        {isCurrentPageQueued ? (
                          <>
                            <Check className="w-4 h-4 shrink-0" />
                            <span>Page {currentPage} Added</span>
                          </>
                        ) : (
                          <>
                            <Plus className="w-4 h-4 shrink-0 text-rose-600" />
                            <span>Add Page {currentPage}</span>
                          </>
                        )}
                      </div>
                      <div
                        className={`text-[10px] mt-0.5 truncate ${
                          isCurrentPageQueued ? 'text-emerald-100' : 'text-rose-700/85'
                        }`}
                      >
                        {isCurrentPageQueued
                          ? `Click to remove from ${activeQueue.name}`
                          : `Not in ${activeQueue.name}`}
                      </div>
                    </div>
                    {hotkeys.length > 0 && (
                      <span
                        title={`Toggle hotkey: ${hotkeys.map(formatHotkeyDisplay).join(' / ')}`}
                        className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded shrink-0 ${
                          isCurrentPageQueued
                            ? 'bg-emerald-700/70 text-emerald-100 border border-emerald-500/60'
                            : 'bg-white/90 text-rose-700 border border-rose-200'
                        }`}
                      >
                        {formatHotkeyDisplay(hotkeys[0])}
                      </span>
                    )}
                  </button>

                  {/* Chunk-Selection Controls */}
                  <div className="space-y-1.5">
                    {smartRange && (
                      <button
                        type="button"
                        onClick={() => {
                          const range: number[] = [];
                          for (let p = smartRange.min; p <= smartRange.max; p++) {
                            range.push(p);
                          }
                          onAddPages(range);
                        }}
                        className="w-full px-2.5 py-1.5 rounded-md border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors"
                      >
                        <Plus className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                        <span>
                          Add {smartRange.min}-{smartRange.max} ({smartRange.max - smartRange.min + 1} pages)
                        </span>
                      </button>
                    )}

                    {autoAddOnScroll && lastAutoAddSkippedPage !== null && (
                      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-amber-50 border border-amber-200 text-[11px] text-amber-900">
                        <span className="leading-snug min-w-0">
                          <span className="font-semibold">Page {lastAutoAddSkippedPage} skipped</span>
                          {' — Auto-Add is still on'}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={onToggleAutoAddOnScroll}
                            className="px-1.5 py-0.5 rounded bg-amber-200/80 hover:bg-amber-300 text-amber-950 text-[10px] font-semibold transition-colors whitespace-nowrap"
                          >
                            Turn off
                          </button>
                          <button
                            type="button"
                            onClick={onDismissAutoAddSkipHint}
                            title="Dismiss"
                            aria-label="Dismiss skipped page hint"
                            className="p-0.5 rounded text-amber-700 hover:text-amber-950 hover:bg-amber-200/60 transition-colors"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={onToggleAutoAddOnScroll}
                      aria-pressed={autoAddOnScroll}
                      className={`w-full px-2.5 py-1.5 rounded-md border text-left transition-colors flex items-center justify-between gap-2 ${
                        autoAddOnScroll
                          ? 'bg-emerald-600 text-white border-emerald-700 hover:bg-emerald-700'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100 hover:border-slate-300'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-[11px] font-semibold leading-tight">
                          {autoAddOnScroll && autoAddAnchorPage !== null
                            ? `Auto-Add ON (from p.${autoAddAnchorPage})`
                            : `Auto-Add while scrolling: ${autoAddOnScroll ? 'ON' : 'OFF'}`}
                        </div>
                        <div
                          className={`text-[10px] leading-tight mt-0.5 ${
                            autoAddOnScroll ? 'text-emerald-100' : 'text-slate-500'
                          }`}
                        >
                          {autoAddOnScroll
                            ? 'Scroll back to undo overshoot'
                            : 'Scroll to add every page you pass'}
                        </div>
                      </div>
                      <span
                        className={`w-8 h-4 rounded-full p-0.5 flex items-center shrink-0 transition-colors ${
                          autoAddOnScroll ? 'bg-emerald-800 justify-end' : 'bg-slate-300 justify-start'
                        }`}
                      >
                        <span className="w-3 h-3 rounded-full bg-white shadow-2xs" />
                      </span>
                    </button>

                    {isSearchOpen && searchMatchingPages.length > 0 && (
                      <button
                        type="button"
                        onClick={() => onAddPages(searchMatchingPages)}
                        className="w-full px-2.5 py-1.5 rounded-md border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors"
                      >
                        <Search className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                        <span>
                          + Add Search Pages ({searchMatchingPages.length})
                        </span>
                      </button>
                    )}
                  </div>

                  {/* Compact Range Display + Copy / Save .txt / Create Folder */}
                  <div className="rounded-md border border-slate-200 bg-slate-50 p-2 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-200/80 text-slate-700 text-[10px] font-semibold tabular-nums">
                        {queuedCount} {queuedCount === 1 ? 'page' : 'pages'}
                      </span>
                      <button
                        type="button"
                        disabled={!hasQueuedPages}
                        onClick={onClearActiveQueue}
                        className="text-[10px] font-medium text-slate-500 hover:text-rose-600 disabled:opacity-35 disabled:pointer-events-none"
                      >
                        Clear
                      </button>
                    </div>
                    <input
                      type="text"
                      value={rangeDraft}
                      disabled={isBusy}
                      aria-label="Queued page range"
                      placeholder="e.g. 1-5, 8, 12"
                      title={
                        compactRange
                          ? `Edit pages directly (e.g. 1-5, 8, 12) — current: ${compactRange}`
                          : 'Type page numbers or ranges (e.g. 1-5, 8, 12) and press Enter'
                      }
                      onFocus={() => {
                        isRangeFocusedRef.current = true;
                      }}
                      onChange={(e) => {
                        setRangeDraft(e.target.value);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.stopPropagation();
                          skipNextRangeBlurRef.current = true;
                          isRangeFocusedRef.current = false;
                          commitRangeDraft();
                          e.currentTarget.blur();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          e.stopPropagation();
                          skipNextRangeBlurRef.current = true;
                          isRangeFocusedRef.current = false;
                          setRangeDraft(compactRange);
                          e.currentTarget.blur();
                        }
                      }}
                      onBlur={() => {
                        isRangeFocusedRef.current = false;
                        if (skipNextRangeBlurRef.current) {
                          skipNextRangeBlurRef.current = false;
                          return;
                        }
                        commitRangeDraft();
                      }}
                      className={`w-full px-2 py-1.5 rounded bg-white border border-slate-200 font-mono text-[11px] focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/30 placeholder:text-slate-400 placeholder:italic placeholder:font-normal transition-colors ${
                        hasQueuedPages ? 'text-slate-900 font-semibold' : 'text-slate-700'
                      }`}
                    />
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={!hasQueuedPages}
                        onClick={() => void handleCopyRange()}
                        title={
                          hasQueuedPages
                            ? `Copy "${compactRange}" to clipboard`
                            : 'Add pages first'
                        }
                        className="flex-1 px-1.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-medium text-slate-700 flex items-center justify-center gap-1 transition-colors disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap"
                      >
                        <Copy className="w-3 h-3 shrink-0" />
                        <span>Copy</span>
                      </button>
                      <button
                        type="button"
                        disabled={!hasQueuedPages}
                        onClick={() => void handleSaveTextFile()}
                        title={
                          hasQueuedPages
                            ? `Save empty "${buildQueueArtifactName(activeQueue.name, activeQueue.pages)}.txt"`
                            : 'Add pages first'
                        }
                        className="flex-1 px-1.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-medium text-slate-700 flex items-center justify-center gap-1 transition-colors disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap"
                      >
                        <FileText className="w-3 h-3 shrink-0" />
                        <span>Save .txt</span>
                      </button>
                      <button
                        type="button"
                        disabled={!hasQueuedPages}
                        onClick={() => void handleCreateFolder()}
                        title={
                          hasQueuedPages
                            ? `Create empty folder "${buildQueueArtifactName(activeQueue.name, activeQueue.pages)}"`
                            : 'Add pages first'
                        }
                        className="px-2 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-medium text-slate-700 flex items-center justify-center gap-1 transition-colors disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap shrink-0"
                      >
                        <FolderPlus className="w-3 h-3 shrink-0" />
                        <span>Create Folder</span>
                      </button>
                    </div>
                  </div>

                  {/* Batch Page Operations Row */}
                  <div className="pt-0.5 border-t border-slate-200 flex items-center gap-1">
                    <button
                      type="button"
                      disabled={!hasQueuedPages || isBusy}
                      onClick={() => onPrintQueuedPages(activeQueue.pages, activeQueue.name)}
                      title={`Print ${queuedCount} queued page(s)`}
                      className="flex-1 px-2 py-1.5 rounded border border-slate-300 bg-white hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-[11px] font-medium text-slate-700 flex items-center justify-center gap-1 transition-colors disabled:opacity-40 disabled:pointer-events-none"
                    >
                      <Printer className="w-3.5 h-3.5 shrink-0" />
                      <span>Print</span>
                    </button>

                    <div ref={extractWrapRef} className="relative flex-1">
                      <button
                        type="button"
                        disabled={!hasQueuedPages || isBusy}
                        onClick={() => setExtractMenuOpen((v) => !v)}
                        title="Extract queued pages to New Tab or Export PDF"
                        className={`w-full px-2 py-1.5 rounded border text-[11px] font-medium flex items-center justify-center gap-1 transition-colors disabled:opacity-40 disabled:pointer-events-none ${
                          extractMenuOpen
                            ? 'bg-blue-50 border-blue-400 text-blue-700'
                            : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <FileOutput className="w-3.5 h-3.5 shrink-0" />
                        <span>Extract</span>
                        <ChevronDown className="w-2.5 h-2.5 shrink-0" />
                      </button>
                      {extractMenuOpen && (
                        <div className="absolute left-0 bottom-full mb-1 w-36 bg-white border border-slate-300 rounded-md shadow-xl py-1 z-20">
                          <button
                            type="button"
                            onClick={() => {
                              setExtractMenuOpen(false);
                              onExtractQueuedPages(activeQueue.pages, 'new-tab');
                            }}
                            className="w-full px-2.5 py-1.5 text-left text-[11px] font-medium text-slate-700 hover:bg-blue-50 hover:text-blue-700 transition-colors"
                          >
                            New Tab
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setExtractMenuOpen(false);
                              onExtractQueuedPages(activeQueue.pages, 'export');
                            }}
                            className="w-full px-2.5 py-1.5 text-left text-[11px] font-medium text-slate-700 hover:bg-blue-50 hover:text-blue-700 transition-colors"
                          >
                            Export PDF
                          </button>
                        </div>
                      )}
                    </div>

                    <div data-search-target="page-queue-rotate" className="inline-flex items-center rounded border border-slate-300 bg-white overflow-hidden shrink-0">
                      <button
                        type="button"
                        disabled={!hasQueuedPages || isBusy}
                        onClick={() => onRotateQueuedPages(activeQueue.pages, -90)}
                        title="Rotate queued pages -90°"
                        aria-label="Rotate queued pages left 90 degrees"
                        className="px-1.5 py-1.5 text-slate-700 hover:bg-slate-100 hover:text-slate-950 transition-colors disabled:opacity-40 disabled:pointer-events-none"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                      <span className="w-px h-4 bg-slate-200" />
                      <button
                        type="button"
                        disabled={!hasQueuedPages || isBusy}
                        onClick={() => onRotateQueuedPages(activeQueue.pages, 90)}
                        title="Rotate queued pages +90°"
                        aria-label="Rotate queued pages right 90 degrees"
                        className="px-1.5 py-1.5 text-slate-700 hover:bg-slate-100 hover:text-slate-950 transition-colors disabled:opacity-40 disabled:pointer-events-none"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <button
                      type="button"
                      data-search-target="page-queue-delete"
                      disabled={!canDeleteQueuedPages}
                      onClick={() => onDeleteQueuedPages(activeQueue.pages, activeQueue.name)}
                      title={
                        queuedCount >= numPages && hasQueuedPages
                          ? 'Cannot delete all pages from the document'
                          : `Delete ${queuedCount} queued page(s)`
                      }
                      aria-label="Delete queued pages"
                      className="px-2 py-1.5 rounded border border-slate-300 bg-white hover:bg-rose-50 hover:border-rose-300 text-slate-600 hover:text-rose-600 transition-colors disabled:opacity-40 disabled:pointer-events-none shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
          {/* Persistent muted accent seam line along any touching edge */}
          {touchingEdges.top && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-30"
            />
          )}
          {touchingEdges.bottom && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute bottom-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-30"
            />
          )}
          {touchingEdges.left && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 bottom-0 left-0 w-[1.5px] bg-blue-500/60 z-30"
            />
          )}
          {touchingEdges.right && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 bottom-0 right-0 w-[1.5px] bg-blue-500/60 z-30"
            />
          )}
          {!isCollapsed && (
            <ModalResizeHandles
              onResizePointerDown={handleResizePointerDown}
              onDoubleClickReset={resetSize}
              label="Resize Page Queue widget"
            />
          )}
        </div>
      )}
    </OverlayPortal>
  );
};
