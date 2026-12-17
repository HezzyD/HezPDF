import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  DeskewJobState,
  ExportDiagnosticReport,
  ExportSanitizationSummary,
  PageQueue,
  PrintSettings,
  SearchMatch,
  ToolId,
} from '../types/pdf';
import {
  loadPageQueueHotkeys,
  normalizePageQueueHotkey,
  savePageQueueHotkeys,
} from '../utils/settingsPersistence';
import { formatPageRange, normalizeQueuePages } from '../utils/pageQueues';
import { hasActiveDocument } from '../utils/pdfJsLazyLoader';
import type { TabScopedUiState } from '../utils/appHelpers';

export interface PageQueueActionDelegates {
  isRenderingExactPrint: boolean;
  printSettingsByTabRef: React.MutableRefObject<Record<string, PrintSettings>>;
  setActivePrintSettings: React.Dispatch<React.SetStateAction<PrintSettings>>;
  resolveInitialPrintSettingsForTab: (tabId: string) => PrintSettings;
  handleExtractPages: (rangeStr: string, destination: 'new-tab' | 'export') => Promise<void>;
  rotatePagesInternal: (
    targetPagesRaw: number[],
    delta: number,
    toastLabel?: string
  ) => Promise<boolean>;
  handleDeletePages: (rangeStr: string) => Promise<void>;
}

export interface UsePageQueueModeParams {
  activeDocTabId: string | null;
  tabUiByTabId: Record<string, TabScopedUiState>;
  setTabUiFieldForTab: <K extends keyof TabScopedUiState>(
    tabId: string | null | undefined,
    key: K,
    valueOrUpdater: React.SetStateAction<TabScopedUiState[K]>
  ) => void;
  pdfDoc: PDFDocumentProxy | null;
  pdfBytes: Uint8Array | null;
  fileName: string;
  numPages: number;
  currentPage: number;
  currentPageRef: React.MutableRefObject<number>;
  isBusy: boolean;
  deskewJobsByTab: Record<string, DeskewJobState>;
  searchOpen: boolean;
  searchMatches: SearchMatch[];
  setPrintModalOpen: (open: boolean) => void;
  rotateModalOpen: boolean;
  pageModalMode: 'insert' | 'delete' | 'extract' | null;
  signatureStampsModalScope: 'signature' | 'stamp' | null;
  clipboardModalOpen: boolean;
  fixScanModalOpen: boolean;
  ocrOptionsModalOpen: boolean;
  snapSettingsOpen: boolean;
  adjustSnapModalOpen: boolean;
  presetModalOpen: boolean;
  capListModalTool: ToolId | null;
  savedTextModalOpen: boolean;
  formFieldPropsAnnotId: string | null;
  passwordPromptState: { fileName: string; isRetry: boolean } | null;
  exportDiagnostic: ExportDiagnosticReport | null;
  exportSanitizationNotice: ExportSanitizationSummary | null;
  printModalOpen: boolean;
  insertionModalOpen: boolean;
  showToast: (msg: string, action?: { label: string; onClick: () => void } | null) => void;
  delegatesRef: React.MutableRefObject<PageQueueActionDelegates | null>;
}

export function usePageQueueMode({
  activeDocTabId,
  tabUiByTabId,
  setTabUiFieldForTab,
  pdfDoc,
  pdfBytes,
  fileName,
  numPages,
  currentPage,
  currentPageRef,
  isBusy,
  deskewJobsByTab,
  searchOpen,
  searchMatches,
  setPrintModalOpen,
  rotateModalOpen,
  pageModalMode,
  signatureStampsModalScope,
  clipboardModalOpen,
  fixScanModalOpen,
  ocrOptionsModalOpen,
  snapSettingsOpen,
  adjustSnapModalOpen,
  presetModalOpen,
  capListModalTool,
  savedTextModalOpen,
  formFieldPropsAnnotId,
  passwordPromptState,
  exportDiagnostic,
  exportSanitizationNotice,
  printModalOpen,
  insertionModalOpen,
  showToast,
  delegatesRef,
}: UsePageQueueModeParams) {
  const [pageQueues, setPageQueues] = useState<PageQueue[]>([]);
  const pageQueuesRef = useRef<PageQueue[]>(pageQueues);
  pageQueuesRef.current = pageQueues;
  const [activePageQueueId, setActivePageQueueId] = useState<string | null>(null);
  const activePageQueueIdRef = useRef<string | null>(activePageQueueId);
  activePageQueueIdRef.current = activePageQueueId;
  const [pageQueueHotkeys, setPageQueueHotkeys] = useState<string[]>(() => loadPageQueueHotkeys());
  const [autoAddOnScroll, setAutoAddOnScroll] = useState<boolean>(false);
  const [autoAddAnchorPage, setAutoAddAnchorPage] = useState<number | null>(null);
  const [lastAutoAddSkippedPage, setLastAutoAddSkippedPage] = useState<number | null>(null);
  const [lastQueuedPage, setLastQueuedPage] = useState<number | null>(null);
  const autoAddSessionRef = useRef<{
    basePages: number[];
    anchorPage: number;
    excludedPages: Set<number>;
  } | null>(null);

  const resetAutoAddSession = useCallback(() => {
    setAutoAddOnScroll(false);
    autoAddSessionRef.current = null;
    setAutoAddAnchorPage(null);
    setLastAutoAddSkippedPage(null);
  }, []);

  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === 'hezpdf.pageQueueHotkeys.v1') {
        setPageQueueHotkeys(loadPageQueueHotkeys());
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  // --- Page Queue Mode: derived state, gap-free auto-add, hotkeys, and batch operations ---
  const pageQueueModeActive = Boolean(
    activeDocTabId && (pdfBytes || numPages > 0) && tabUiByTabId[activeDocTabId]?.pageQueueOpen
  );

  const activePageQueue = useMemo(() => {
    if (pageQueues.length === 0) return null;
    if (activePageQueueId) {
      const found = pageQueues.find((q) => q.id === activePageQueueId);
      if (found) return found;
    }
    return pageQueues[0];
  }, [pageQueues, activePageQueueId]);

  const activeQueuePageSet = useMemo(
    () => new Set(activePageQueue?.pages || []),
    [activePageQueue]
  );

  const otherQueueNamesByPage = useMemo(() => {
    const map = new Map<number, string[]>();
    if (!pageQueueModeActive || pageQueues.length <= 1) return map;
    for (const q of pageQueues) {
      if (activePageQueue && q.id === activePageQueue.id) continue;
      for (const p of q.pages) {
        const list = map.get(p);
        if (list) list.push(q.name);
        else map.set(p, [q.name]);
      }
    }
    return map;
  }, [pageQueueModeActive, pageQueues, activePageQueue]);

  const searchMatchingPages = useMemo(() => {
    if (!searchOpen || searchMatches.length === 0) return [];
    return normalizeQueuePages(
      searchMatches.map((m) => m.pageNumber),
      numPages > 0 ? numPages : undefined
    );
  }, [searchOpen, searchMatches, numPages]);

  const lastQueueShiftAnchorRef = useRef<number | null>(null);

  const computeAutoAddPages = useCallback(
    (
      session: { basePages: number[]; anchorPage: number; excludedPages: Set<number> },
      targetPage: number,
      maxPages: number
    ): number[] => {
      const safeMax = Math.max(1, Math.floor(maxPages));
      const anchor = Math.max(1, Math.min(safeMax, Math.floor(session.anchorPage)));
      const target = Math.max(1, Math.min(safeMax, Math.floor(targetPage)));
      const minP = Math.min(anchor, target);
      const maxP = Math.max(anchor, target);
      const combined: number[] = [...session.basePages];
      for (let p = minP; p <= maxP; p++) {
        combined.push(p);
      }
      const filtered =
        session.excludedPages.size > 0
          ? combined.filter((p) => !session.excludedPages.has(p))
          : combined;
      return normalizeQueuePages(filtered, safeMax);
    },
    []
  );

  const arePageListsEqual = (a: number[], b: number[]): boolean => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  };

  const handleTogglePageQueueMode = useCallback(() => {
    if (!activeDocTabId || (!pdfBytes && numPages === 0) || numPages === 0) return;
    const nextVal = !Boolean(tabUiByTabId[activeDocTabId]?.pageQueueOpen);
    if (!nextVal) {
      resetAutoAddSession();
    } else if (!activePageQueueId && pageQueues.length > 0) {
      setActivePageQueueId(pageQueues[0].id);
    }
    setTabUiFieldForTab(activeDocTabId, 'pageQueueOpen', nextVal);
  }, [
    activeDocTabId,
    pdfBytes,
    numPages,
    tabUiByTabId,
    activePageQueueId,
    pageQueues,
    resetAutoAddSession,
    setTabUiFieldForTab,
  ]);

  const handleClosePageQueueMode = useCallback(() => {
    if (!activeDocTabId) return;
    resetAutoAddSession();
    setTabUiFieldForTab(activeDocTabId, 'pageQueueOpen', false);
  }, [activeDocTabId, resetAutoAddSession, setTabUiFieldForTab]);

  const handleSelectPageQueue = useCallback(
    (queueId: string) => {
      setActivePageQueueId(queueId);
      resetAutoAddSession();
      setLastQueuedPage(null);
      lastQueueShiftAnchorRef.current = null;
    },
    [resetAutoAddSession]
  );

  const handleCreatePageQueue = useCallback(
    (rawName: string) => {
      const trimmed = rawName.trim();
      if (!trimmed) return;
      const now = Date.now();
      const nextQueue: PageQueue = {
        id: `pq-${now}-${Math.random().toString(36).slice(2, 7)}`,
        name: trimmed,
        pages: [],
        createdAt: now,
        updatedAt: now,
      };
      setPageQueues((prev) => [...prev, nextQueue]);
      setActivePageQueueId(nextQueue.id);
      resetAutoAddSession();
      setLastQueuedPage(null);
      lastQueueShiftAnchorRef.current = null;
    },
    [resetAutoAddSession]
  );

  const handleCreateQueueWithPages = useCallback(
    (rawName: string, pages: number[]): string | null => {
      const trimmed = rawName.trim();
      if (!trimmed) return null;
      const cleanPages = normalizeQueuePages(pages, numPages > 0 ? numPages : undefined);
      const now = Date.now();
      const nextQueue: PageQueue = {
        id: `pq-${now}-${Math.random().toString(36).slice(2, 7)}`,
        name: trimmed,
        pages: cleanPages,
        createdAt: now,
        updatedAt: now,
      };
      setPageQueues((prev) => [...prev, nextQueue]);
      setActivePageQueueId(nextQueue.id);
      resetAutoAddSession();
      setLastQueuedPage(cleanPages.length > 0 ? cleanPages[cleanPages.length - 1] : null);
      lastQueueShiftAnchorRef.current =
        cleanPages.length > 0 ? cleanPages[cleanPages.length - 1] : null;
      return nextQueue.id;
    },
    [numPages, resetAutoAddSession]
  );

  const handleSetQueuePages = useCallback(
    (queueId: string, pages: number[]) => {
      const cleanPages = normalizeQueuePages(pages, numPages > 0 ? numPages : undefined);
      const now = Date.now();
      if (activePageQueue?.id === queueId && autoAddOnScroll) {
        resetAutoAddSession();
      }
      setPageQueues((prev) =>
        prev.map((q) => {
          if (q.id !== queueId) return q;
          if (arePageListsEqual(q.pages, cleanPages)) return q;
          return { ...q, pages: cleanPages, updatedAt: now };
        })
      );
      if (activePageQueue?.id === queueId) {
        const lastP = cleanPages.length > 0 ? cleanPages[cleanPages.length - 1] : null;
        setLastQueuedPage(lastP);
        lastQueueShiftAnchorRef.current = lastP;
      }
    },
    [numPages, activePageQueue?.id, autoAddOnScroll, resetAutoAddSession]
  );

  const handleRenamePageQueue = useCallback((queueId: string, nextName: string) => {
    const trimmed = nextName.trim();
    if (!trimmed) return;
    const now = Date.now();
    setPageQueues((prev) =>
      prev.map((q) => (q.id === queueId ? { ...q, name: trimmed, updatedAt: now } : q))
    );
  }, []);

  const handleDeletePageQueue = useCallback(
    (queueId: string) => {
      const target = pageQueues.find((q) => q.id === queueId);
      if (!target) return;
      const remaining = pageQueues.filter((q) => q.id !== queueId);
      setPageQueues(remaining);
      if (activePageQueue?.id === queueId) {
        setActivePageQueueId(remaining[0]?.id ?? null);
        resetAutoAddSession();
        setLastQueuedPage(null);
        lastQueueShiftAnchorRef.current = null;
      }
      showToast(`Deleted queue "${target.name}".`);
    },
    [pageQueues, activePageQueue, showToast, resetAutoAddSession]
  );

  const handleAddQueuePages = useCallback(
    (pagesToAdd: number[]) => {
      if (!activePageQueue || pagesToAdd.length === 0) return;
      const maxP = numPages > 0 ? numPages : undefined;
      const cleanAdd = normalizeQueuePages(pagesToAdd, maxP);
      if (cleanAdd.length === 0) return;
      const targetId = activePageQueue.id;
      const now = Date.now();

      const session = autoAddOnScroll ? autoAddSessionRef.current : null;
      if (session && numPages > 0) {
        for (const p of cleanAdd) {
          session.excludedPages.delete(p);
        }
        session.basePages = normalizeQueuePages([...session.basePages, ...cleanAdd], numPages);
        const nextPages = computeAutoAddPages(session, currentPageRef.current, numPages);
        setPageQueues((prev) =>
          prev.map((q) => {
            if (q.id !== targetId) return q;
            if (arePageListsEqual(q.pages, nextPages)) return q;
            return { ...q, pages: nextPages, updatedAt: now };
          })
        );
        const addSet = new Set(cleanAdd);
        setLastAutoAddSkippedPage((prev) => (prev !== null && addSet.has(prev) ? null : prev));
      } else {
        setPageQueues((prev) =>
          prev.map((q) => {
            if (q.id !== targetId) return q;
            const merged = normalizeQueuePages([...q.pages, ...cleanAdd], maxP);
            if (arePageListsEqual(q.pages, merged)) return q;
            return { ...q, pages: merged, updatedAt: now };
          })
        );
      }

      const lastAdded = cleanAdd[cleanAdd.length - 1];
      setLastQueuedPage(lastAdded);
      lastQueueShiftAnchorRef.current = lastAdded;
    },
    [activePageQueue, numPages, autoAddOnScroll, computeAutoAddPages, currentPageRef]
  );

  const handleToggleQueuePage = useCallback(
    (pageNum: number, shiftKey = false) => {
      if (!activePageQueue || numPages <= 0) return;
      const clamped = Math.max(1, Math.min(numPages, Math.floor(pageNum)));
      const targetId = activePageQueue.id;
      const now = Date.now();
      const session = autoAddOnScroll ? autoAddSessionRef.current : null;

      if (shiftKey && lastQueueShiftAnchorRef.current !== null) {
        const anchor = Math.max(1, Math.min(numPages, lastQueueShiftAnchorRef.current));
        const minP = Math.min(anchor, clamped);
        const maxP = Math.max(anchor, clamped);
        const rangePages: number[] = [];
        for (let p = minP; p <= maxP; p++) rangePages.push(p);
        const rangeSet = new Set(rangePages);
        const clickedAlreadyIn = activePageQueue.pages.includes(clamped);

        if (session) {
          const cur = Math.max(1, Math.min(numPages, currentPageRef.current));
          const activeMin = Math.min(session.anchorPage, cur);
          const activeMax = Math.max(session.anchorPage, cur);
          if (clickedAlreadyIn) {
            for (const p of rangePages) {
              session.excludedPages.add(p);
            }
            setLastAutoAddSkippedPage(clamped);
          } else {
            const extraBase: number[] = [];
            for (const p of rangePages) {
              session.excludedPages.delete(p);
              if (p < activeMin || p > activeMax) {
                extraBase.push(p);
              }
            }
            if (extraBase.length > 0) {
              session.basePages = normalizeQueuePages([...session.basePages, ...extraBase], numPages);
            }
            setLastAutoAddSkippedPage((prev) =>
              prev !== null && rangeSet.has(prev) ? null : prev
            );
          }
          const nextPages = computeAutoAddPages(session, cur, numPages);
          setPageQueues((prev) =>
            prev.map((q) => {
              if (q.id !== targetId) return q;
              if (arePageListsEqual(q.pages, nextPages)) return q;
              return { ...q, pages: nextPages, updatedAt: now };
            })
          );
        } else {
          setPageQueues((prev) =>
            prev.map((q) => {
              if (q.id !== targetId) return q;
              const nextPages = clickedAlreadyIn
                ? q.pages.filter((p) => !rangeSet.has(p))
                : normalizeQueuePages([...q.pages, ...rangePages], numPages);
              return { ...q, pages: nextPages, updatedAt: now };
            })
          );
        }
        lastQueueShiftAnchorRef.current = clamped;
        if (!clickedAlreadyIn) {
          setLastQueuedPage(clamped);
        }
        return;
      }

      const alreadyIn = activePageQueue.pages.includes(clamped);
      if (session) {
        const cur = Math.max(1, Math.min(numPages, currentPageRef.current));
        const activeMin = Math.min(session.anchorPage, cur);
        const activeMax = Math.max(session.anchorPage, cur);
        if (alreadyIn) {
          session.excludedPages.add(clamped);
          setLastAutoAddSkippedPage(clamped);
        } else {
          session.excludedPages.delete(clamped);
          if (clamped < activeMin || clamped > activeMax) {
            session.basePages = normalizeQueuePages([...session.basePages, clamped], numPages);
          }
          setLastAutoAddSkippedPage((prev) => (prev === clamped ? null : prev));
        }
        const nextPages = computeAutoAddPages(session, cur, numPages);
        setPageQueues((prev) =>
          prev.map((q) => {
            if (q.id !== targetId) return q;
            if (arePageListsEqual(q.pages, nextPages)) return q;
            return { ...q, pages: nextPages, updatedAt: now };
          })
        );
      } else {
        setPageQueues((prev) =>
          prev.map((q) => {
            if (q.id !== targetId) return q;
            const nextPages = alreadyIn
              ? q.pages.filter((p) => p !== clamped)
              : normalizeQueuePages([...q.pages, clamped], numPages);
            return { ...q, pages: nextPages, updatedAt: now };
          })
        );
      }
      lastQueueShiftAnchorRef.current = clamped;
      if (!alreadyIn) {
        setLastQueuedPage(clamped);
      }
    },
    [activePageQueue, numPages, autoAddOnScroll, computeAutoAddPages, currentPageRef]
  );

  const handleTogglePageInQueue = useCallback(
    (pageNum: number, queueId?: string) => {
      if (numPages <= 0) return;
      const clamped = Math.max(1, Math.min(numPages, Math.floor(pageNum)));
      const now = Date.now();

      if (pageQueues.length === 0) {
        const nextQueue: PageQueue = {
          id: `pq-${now}-${Math.random().toString(36).slice(2, 7)}`,
          name: 'Print Queue',
          pages: [clamped],
          createdAt: now,
          updatedAt: now,
        };
        setPageQueues([nextQueue]);
        setActivePageQueueId(nextQueue.id);
        setLastQueuedPage(clamped);
        lastQueueShiftAnchorRef.current = clamped;
        showToast(`Added Page ${clamped} to "${nextQueue.name}".`);
        return;
      }

      const targetQueue = queueId
        ? pageQueues.find((q) => q.id === queueId)
        : activePageQueue ?? pageQueues[0];
      if (!targetQueue) return;

      if (activePageQueue && targetQueue.id === activePageQueue.id && autoAddOnScroll) {
        handleToggleQueuePage(clamped, false);
        return;
      }

      const alreadyIn = targetQueue.pages.includes(clamped);
      setPageQueues((prev) =>
        prev.map((q) => {
          if (q.id !== targetQueue.id) return q;
          const nextPages = alreadyIn
            ? q.pages.filter((p) => p !== clamped)
            : normalizeQueuePages([...q.pages, clamped], numPages);
          return { ...q, pages: nextPages, updatedAt: now };
        })
      );
      if (activePageQueue?.id === targetQueue.id) {
        lastQueueShiftAnchorRef.current = clamped;
        if (!alreadyIn) setLastQueuedPage(clamped);
      }
      showToast(
        alreadyIn
          ? `Removed Page ${clamped} from "${targetQueue.name}".`
          : `Added Page ${clamped} to "${targetQueue.name}".`
      );
    },
    [numPages, pageQueues, activePageQueue, autoAddOnScroll, handleToggleQueuePage, showToast]
  );

  const handleToggleQueuePagesGroup = useCallback(
    (groupPages: number[]) => {
      if (!activePageQueue || groupPages.length === 0 || numPages <= 0) return;
      const cleanGroup = normalizeQueuePages(groupPages, numPages);
      if (cleanGroup.length === 0) return;
      const targetId = activePageQueue.id;
      const groupSet = new Set(cleanGroup);
      const allQueued = cleanGroup.every((p) => activePageQueue.pages.includes(p));
      const now = Date.now();
      const session = autoAddOnScroll ? autoAddSessionRef.current : null;

      if (session) {
        const cur = Math.max(1, Math.min(numPages, currentPageRef.current));
        const activeMin = Math.min(session.anchorPage, cur);
        const activeMax = Math.max(session.anchorPage, cur);
        if (allQueued) {
          for (const p of cleanGroup) {
            session.excludedPages.add(p);
          }
          setLastAutoAddSkippedPage(cleanGroup[0]);
        } else {
          const extraBase: number[] = [];
          for (const p of cleanGroup) {
            session.excludedPages.delete(p);
            if (p < activeMin || p > activeMax) {
              extraBase.push(p);
            }
          }
          if (extraBase.length > 0) {
            session.basePages = normalizeQueuePages([...session.basePages, ...extraBase], numPages);
          }
          setLastAutoAddSkippedPage((prev) =>
            prev !== null && groupSet.has(prev) ? null : prev
          );
        }
        const nextPages = computeAutoAddPages(session, cur, numPages);
        setPageQueues((prev) =>
          prev.map((q) => {
            if (q.id !== targetId) return q;
            if (arePageListsEqual(q.pages, nextPages)) return q;
            return { ...q, pages: nextPages, updatedAt: now };
          })
        );
      } else {
        setPageQueues((prev) =>
          prev.map((q) => {
            if (q.id !== targetId) return q;
            const nextPages = allQueued
              ? q.pages.filter((p) => !groupSet.has(p))
              : normalizeQueuePages([...q.pages, ...cleanGroup], numPages);
            return { ...q, pages: nextPages, updatedAt: now };
          })
        );
      }

      if (!allQueued) {
        const lastP = cleanGroup[cleanGroup.length - 1];
        setLastQueuedPage(lastP);
        lastQueueShiftAnchorRef.current = lastP;
      }
    },
    [activePageQueue, numPages, autoAddOnScroll, computeAutoAddPages, currentPageRef]
  );

  const handleClearActiveQueue = useCallback(() => {
    if (!activePageQueue || (activePageQueue.pages.length === 0 && !autoAddOnScroll)) return;
    const targetId = activePageQueue.id;
    const now = Date.now();
    resetAutoAddSession();
    setPageQueues((prev) =>
      prev.map((q) => (q.id === targetId ? { ...q, pages: [], updatedAt: now } : q))
    );
    setLastQueuedPage(null);
    lastQueueShiftAnchorRef.current = null;
  }, [activePageQueue, autoAddOnScroll, resetAutoAddSession]);

  const handleToggleAutoAddOnScroll = useCallback(() => {
    if (!activePageQueue || numPages <= 0) return;
    if (autoAddOnScroll) {
      resetAutoAddSession();
      return;
    }
    const cur = Math.max(1, Math.min(numPages, currentPageRef.current));
    const session = {
      basePages: [...activePageQueue.pages],
      anchorPage: cur,
      excludedPages: new Set<number>(),
    };
    autoAddSessionRef.current = session;
    setAutoAddAnchorPage(cur);
    setLastAutoAddSkippedPage(null);
    setAutoAddOnScroll(true);

    const nextPages = computeAutoAddPages(session, cur, numPages);
    const targetId = activePageQueue.id;
    const now = Date.now();
    setPageQueues((list) =>
      list.map((q) => {
        if (q.id !== targetId) return q;
        if (arePageListsEqual(q.pages, nextPages)) return q;
        return { ...q, pages: nextPages, updatedAt: now };
      })
    );
    setLastQueuedPage(cur);
    lastQueueShiftAnchorRef.current = cur;
  }, [
    activePageQueue,
    numPages,
    autoAddOnScroll,
    resetAutoAddSession,
    computeAutoAddPages,
    currentPageRef,
  ]);

  const handleUpdatePageQueueHotkeys = useCallback((nextKeys: string[]) => {
    savePageQueueHotkeys(nextKeys);
    setPageQueueHotkeys(loadPageQueueHotkeys());
  }, []);

  // Rubber-band Auto-Add on Scroll: recomputes inclusive [anchorPage .. currentPage] union basePages minus excludedPages
  useEffect(() => {
    if (!pageQueueModeActive || !autoAddOnScroll || !activePageQueue || numPages <= 0) return;
    const session = autoAddSessionRef.current;
    if (!session) return;
    const nextPages = computeAutoAddPages(session, currentPage, numPages);
    const targetId = activePageQueue.id;
    const now = Date.now();
    setPageQueues((prev) =>
      prev.map((q) => {
        if (q.id !== targetId) return q;
        if (arePageListsEqual(q.pages, nextPages)) return q;
        return { ...q, pages: nextPages, updatedAt: now };
      })
    );
    if (nextPages.includes(currentPage)) {
      setLastQueuedPage(currentPage);
      lastQueueShiftAnchorRef.current = currentPage;
    }
  }, [
    currentPage,
    pageQueueModeActive,
    autoAddOnScroll,
    activePageQueue?.id,
    numPages,
    computeAutoAddPages,
  ]);

  // Customizable Page Queue toggle hotkeys (Enter, Q, P by default)
  useEffect(() => {
    if (!pageQueueModeActive || !activePageQueue || pageQueueHotkeys.length === 0) return;
    const onQueueHotkey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const hasBlockingModal =
        rotateModalOpen ||
        pageModalMode !== null ||
        signatureStampsModalScope !== null ||
        clipboardModalOpen ||
        fixScanModalOpen ||
        ocrOptionsModalOpen ||
        snapSettingsOpen ||
        adjustSnapModalOpen ||
        presetModalOpen ||
        capListModalTool !== null ||
        savedTextModalOpen ||
        Boolean(formFieldPropsAnnotId) ||
        Boolean(passwordPromptState) ||
        Boolean(exportDiagnostic) ||
        Boolean(exportSanitizationNotice) ||
        printModalOpen ||
        insertionModalOpen;
      if (hasBlockingModal) return;

      const targetEl = e.target as HTMLElement | null;
      const activeEl = document.activeElement as HTMLElement | null;
      const isEditable = (el: HTMLElement | null): boolean => {
        if (!el) return false;
        if (el.isContentEditable) return true;
        const tag = el.tagName;
        return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      };
      if (isEditable(targetEl) || isEditable(activeEl)) return;

      if (
        e.key === 'Enter' &&
        (activeEl?.tagName === 'BUTTON' ||
          activeEl?.tagName === 'A' ||
          Boolean(targetEl?.closest('button, a')))
      ) {
        return;
      }

      const pressed = normalizePageQueueHotkey(e.key);
      if (!pressed) return;
      const matched = pageQueueHotkeys.some((k) => k.toLowerCase() === pressed.toLowerCase());
      if (!matched) return;

      e.preventDefault();
      handleToggleQueuePage(currentPageRef.current, false);
    };

    window.addEventListener('keydown', onQueueHotkey);
    return () => window.removeEventListener('keydown', onQueueHotkey);
  }, [
    pageQueueModeActive,
    activePageQueue,
    pageQueueHotkeys,
    handleToggleQueuePage,
    currentPageRef,
    rotateModalOpen,
    pageModalMode,
    signatureStampsModalScope,
    clipboardModalOpen,
    fixScanModalOpen,
    ocrOptionsModalOpen,
    snapSettingsOpen,
    adjustSnapModalOpen,
    presetModalOpen,
    capListModalTool,
    savedTextModalOpen,
    formFieldPropsAnnotId,
    passwordPromptState,
    exportDiagnostic,
    exportSanitizationNotice,
    printModalOpen,
    insertionModalOpen,
  ]);

  // Open Print Studio immediately with the active/selected Page Queue preselected (never auto-executes printing)
  const handlePrintQueuedPages = (pages: number[], queueName: string) => {
    const delegates = delegatesRef.current;
    if (
      !delegates ||
      !hasActiveDocument({ pdfDoc, numPages, tabId: activeDocTabId }) ||
      !activeDocTabId ||
      isBusy ||
      delegates.isRenderingExactPrint ||
      Boolean(deskewJobsByTab[activeDocTabId])
    ) {
      return;
    }
    const sortedPages = normalizeQueuePages(pages, numPages > 0 ? numPages : undefined);
    if (sortedPages.length === 0) return;

    const baseSettings = delegates.resolveInitialPrintSettingsForTab(activeDocTabId);
    const matchedQueueId =
      activePageQueueId ||
      pageQueues.find((q) => q.name === queueName)?.id ||
      baseSettings.selectedQueueId;
    const queuePrintSettings: PrintSettings = {
      ...baseSettings,
      scope: 'queue',
      selectedQueueId: matchedQueueId,
    };
    delegates.printSettingsByTabRef.current[activeDocTabId] = queuePrintSettings;
    delegates.setActivePrintSettings(queuePrintSettings);
    setPrintModalOpen(true);
  };

  const handleExtractQueuedPages = async (
    pages: number[],
    destination: 'new-tab' | 'export'
  ) => {
    const delegates = delegatesRef.current;
    if (!delegates) return;
    const rangeStr = formatPageRange(pages);
    if (!rangeStr) return;
    await delegates.handleExtractPages(rangeStr, destination);
  };

  const handleRotateQueuedPages = async (pages: number[], deltaDeg: number) => {
    const delegates = delegatesRef.current;
    if (!delegates) return;
    const sortedPages = normalizeQueuePages(pages, numPages > 0 ? numPages : undefined);
    if (sortedPages.length === 0) return;
    await delegates.rotatePagesInternal(
      sortedPages,
      deltaDeg,
      `Rotated ${sortedPages.length} queued page(s) by ${deltaDeg > 0 ? `+${deltaDeg}` : deltaDeg}°`
    );
  };

  const handleDeleteQueuedPages = async (pages: number[], queueName: string) => {
    const delegates = delegatesRef.current;
    if (!delegates) return;
    const sortedPages = normalizeQueuePages(pages, numPages > 0 ? numPages : undefined);
    if (sortedPages.length === 0) return;
    if (sortedPages.length >= numPages) {
      showToast('Cannot delete all pages from the document.');
      return;
    }
    const rangeStr = formatPageRange(sortedPages);
    const confirmed = window.confirm(
      `Delete ${sortedPages.length} queued page${sortedPages.length === 1 ? '' : 's'} (${rangeStr}) from "${queueName}" in ${fileName || 'this document'}?`
    );
    if (!confirmed) return;
    await delegates.handleDeletePages(rangeStr);
  };

  return {
    pageQueues,
    setPageQueues,
    pageQueuesRef,
    activePageQueueId,
    setActivePageQueueId,
    activePageQueueIdRef,
    pageQueueHotkeys,
    autoAddOnScroll,
    autoAddAnchorPage,
    lastAutoAddSkippedPage,
    setLastAutoAddSkippedPage,
    lastQueuedPage,
    setLastQueuedPage,
    resetAutoAddSession,
    pageQueueModeActive,
    activePageQueue,
    activeQueuePageSet,
    otherQueueNamesByPage,
    searchMatchingPages,
    handleTogglePageQueueMode,
    handleClosePageQueueMode,
    handleSelectPageQueue,
    handleCreatePageQueue,
    handleCreateQueueWithPages,
    handleSetQueuePages,
    handleRenamePageQueue,
    handleDeletePageQueue,
    handleAddQueuePages,
    handleToggleQueuePage,
    handleTogglePageInQueue,
    handleToggleQueuePagesGroup,
    handleClearActiveQueue,
    handleToggleAutoAddOnScroll,
    handleUpdatePageQueueHotkeys,
    handlePrintQueuedPages,
    handleExtractQueuedPages,
    handleRotateQueuedPages,
    handleDeleteQueuedPages,
  };
}
