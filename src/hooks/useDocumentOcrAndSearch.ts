import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  AnnotationStyle,
  OcrJobState,
  OcrPageState,
  OcrResultBlock,
  OcrRunDiagnostics,
  OcrSpeedMode,
  PageTriageInfo,
  PdfAnnotation,
  PdfDocumentTab,
  SearchMatch,
  ToolId,
  ToolSnapSettingsMap,
  ToolStyleMap,
  VectorLineSnapTarget,
} from '../types/pdf';
import { getOcrGeometryEngine } from '../utils/ocrEngine';
import { createPdfJsLoadingTask } from '../utils/pdfJsConfig';
import { extractTabStateForStorage } from '../utils/workspacePersistence';
import { buildPageUniversalData, getPageUniversalData } from '../utils/pageDataHub';
import { savePersistedTabState } from '../utils/appHelpers';
import { getDesktopBridge } from '../utils/desktopBridge';
import { pageRenderCache } from '../utils/pageRenderCache';
import { ensurePdfJsDoc, hasActiveDocument } from '../utils/pdfJsLazyLoader';
import { DEFAULT_STYLE, INITIAL_TOOL_STYLES, isFormFieldType } from '../utils/styleCapabilities';
import { parseTabOrderPageRange } from '../utils/formTabOrder';
import {
  DEFAULT_FORM_RECOGNITION_OPTIONS,
  FormRecognitionRequest,
  recognizeFormFieldsOnPage,
} from '../utils/formRecognition';

export interface DocumentOcrAndSearchDelegates {
  jumpToPage: (
    pageNum: number,
    options?: {
      skipHistory?: boolean;
      historyLabel?: string;
      totalPagesOverride?: number;
    }
  ) => void;
  recordViewHistorySnapshot: (
    mode: 'debounced' | 'flush-departure' | 'discrete-destination',
    label?: string,
    overridePageNumber?: number
  ) => void;
  scheduleDiscreteDestinationCapture: (
    targetPage: number,
    label?: string,
    delayMs?: number
  ) => void;
  centerHorizontalPanOnMatch?: (pageNum: number, matchEl: HTMLElement) => void;
}

export interface UseDocumentOcrAndSearchParams {
  activeDocTabId: string | null;
  activeDocTabIdRef: React.MutableRefObject<string | null>;
  docTabsRef: React.MutableRefObject<PdfDocumentTab[]>;
  setDocTabs: React.Dispatch<React.SetStateAction<PdfDocumentTab[]>>;
  pdfDoc: PDFDocumentProxy | null;
  pdfDocRevision: number;
  pdfBytes: Uint8Array | null;
  pdfBytesRef: React.MutableRefObject<Uint8Array | null>;
  numPages: number;
  currentPage: number;
  currentPageRef: React.MutableRefObject<number>;
  setCurrentPage: React.Dispatch<React.SetStateAction<number>>;
  virtualWindowRef: React.MutableRefObject<{ start: number; end: number }>;
  isRestoringViewRef: React.MutableRefObject<boolean>;
  viewHistoryScrollDebounceRef: React.MutableRefObject<number | null>;
  searchOpen: boolean;
  setOcrOptionsModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  annotations: PdfAnnotation[];
  setAnnotations: (
    updater: PdfAnnotation[] | ((prev: PdfAnnotation[]) => PdfAnnotation[])
  ) => void;
  activeStyle: AnnotationStyle;
  toolStyles: ToolStyleMap;
  toolSnapSettings: ToolSnapSettingsMap;
  setIsBusy: React.Dispatch<React.SetStateAction<boolean>>;
  recordHistory: () => void;
  showToast: (msg: string, action?: { label: string; onClick: () => void } | null) => void;
  ensureTabBytesSyncedFromRust?: (tabId: string | null) => Promise<Uint8Array | null>;
  delegatesRef: React.MutableRefObject<DocumentOcrAndSearchDelegates | null>;
}

export function useDocumentOcrAndSearch({
  activeDocTabId,
  activeDocTabIdRef,
  docTabsRef,
  setDocTabs,
  pdfDoc,
  pdfDocRevision,
  pdfBytes,
  pdfBytesRef,
  numPages,
  currentPage,
  currentPageRef,
  setCurrentPage,
  virtualWindowRef,
  isRestoringViewRef,
  viewHistoryScrollDebounceRef,
  searchOpen,
  setOcrOptionsModalOpen,
  annotations,
  setAnnotations,
  activeStyle,
  toolStyles,
  toolSnapSettings,
  setIsBusy,
  recordHistory,
  showToast,
  ensureTabBytesSyncedFromRust,
  delegatesRef,
}: UseDocumentOcrAndSearchParams) {
  // Search & Highlight
  const [searchQuery, setSearchQueryState] = useState<string>('');
  const [searchMatches, setSearchMatches] = useState<SearchMatch[]>([]);
  const [activeMatchIdx, setActiveMatchIdx] = useState<number>(0);
  const [isSearching, setIsSearching] = useState<boolean>(false);
  const lastCompletedQueryRef = useRef<string>('');
  const pendingEnterJumpRef = useRef<boolean>(false);
  const [searchIndexProgress, setSearchIndexProgress] = useState<{
    indexedPages: number;
    totalPages: number;
    done: boolean;
  } | null>(null);
  const [searchFocusNonce, setSearchFocusNonce] = useState<number>(0);
  const [searchHasUnocrdScannedPage, setSearchHasUnocrdScannedPage] = useState<boolean>(false);

  const queueJumpOnSearchReady = useCallback(() => {
    pendingEnterJumpRef.current = true;
  }, []);

  const setSearchQuery = useCallback<React.Dispatch<React.SetStateAction<string>>>(
    (action) => {
      setSearchQueryState((prev) => {
        const next = typeof action === 'function' ? action(prev) : action;
        if (next !== prev) {
          pendingEnterJumpRef.current = false;
          setSearchMatches([]);
          setActiveMatchIdx(0);
          setIsSearching(next.trim().length > 0);
        }
        return next;
      });
    },
    []
  );

  // Background OCR, Triage & Raster Line Detection
  const [ocrOptionsDefaultSpeedMode, setOcrOptionsDefaultSpeedMode] =
    useState<OcrSpeedMode>('accurate');
  const [ocrBlocks, setOcrBlocks] = useState<OcrResultBlock[]>([]);
  const ocrBlocksRef = useRef<OcrResultBlock[]>(ocrBlocks);
  ocrBlocksRef.current = ocrBlocks;
  const [ocrPageMeta, setOcrPageMeta] = useState<Record<number, OcrPageState>>({});
  const [detectedLinesByPage, setDetectedLinesByPage] = useState<
    Record<number, VectorLineSnapTarget[]>
  >({});
  const [pageTriageByPage, setPageTriageByPage] = useState<Record<number, PageTriageInfo>>({});
  const [ocrJobsByTab, setOcrJobsByTab] = useState<Record<string, OcrJobState>>({});
  const ocrJobsByTabRef = useRef<Record<string, OcrJobState>>(ocrJobsByTab);
  ocrJobsByTabRef.current = ocrJobsByTab;
  const [postOcrHeadsUpByTab, setPostOcrHeadsUpByTab] = useState<Record<string, boolean>>({});
  const [autoScanCompletePillByTab, setAutoScanCompletePillByTab] = useState<
    Record<string, boolean>
  >({});
  const [ocrDiagnosticsByTab, setOcrDiagnosticsByTab] = useState<
    Record<string, Record<number, OcrRunDiagnostics>>
  >({});
  const [prevOcrDiagnosticsByTab, setPrevOcrDiagnosticsByTab] = useState<
    Record<string, Record<number, OcrRunDiagnostics>>
  >({});
  const [lastOcrDiagnosticsByTab, setLastOcrDiagnosticsByTab] = useState<
    Record<string, OcrRunDiagnostics>
  >({});
  const [ocrSpaceGapMultiplier, setOcrSpaceGapMultiplier] = useState<number>(0.75);
  const ocrSpaceGapMultiplierRef = useRef<number>(0.75);
  ocrSpaceGapMultiplierRef.current = ocrSpaceGapMultiplier;
  const [showRasterLineDebugOverlay, setShowRasterLineDebugOverlay] = useState<boolean>(false);
  const ocrJobAbortRefs = useRef<Record<string, AbortController>>({});
  const ocrPageMetaRef = useRef<Record<number, OcrPageState>>(ocrPageMeta);
  ocrPageMetaRef.current = ocrPageMeta;
  const detectedLinesByPageRef = useRef<Record<number, VectorLineSnapTarget[]>>(detectedLinesByPage);
  detectedLinesByPageRef.current = detectedLinesByPage;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void getOcrGeometryEngine().warmupIfCached?.();
    }, 700);
    return () => window.clearTimeout(timer);
  }, []);
  const pageTriageByPageRef = useRef<Record<number, PageTriageInfo>>(pageTriageByPage);
  pageTriageByPageRef.current = pageTriageByPage;

  // Cancel any active background OCR job scoped to a tab
  const cancelOcrJobForTab = useCallback((tabId: string | null) => {
    if (!tabId) return;
    const ctrl = ocrJobAbortRefs.current[tabId];
    if (ctrl) {
      ctrl.abort();
      delete ocrJobAbortRefs.current[tabId];
    }
    setOcrJobsByTab((prev) => {
      const existing = prev[tabId];
      if (!existing) return prev;
      return {
        ...prev,
        [tabId]: { ...existing, status: 'cancelling' },
      };
    });
  }, []);

  // Clear post-OCR heads-up highlight on user's first click (while keeping text selectable/searchable)
  useEffect(() => {
    if (!activeDocTabId || !postOcrHeadsUpByTab[activeDocTabId]) return;
    const dismissHeadsUp = () => {
      setPostOcrHeadsUpByTab((prev) => {
        if (!prev[activeDocTabId]) return prev;
        const next = { ...prev };
        delete next[activeDocTabId];
        return next;
      });
    };
    window.addEventListener('pointerdown', dismissHeadsUp, { capture: true, once: true });
    return () => {
      window.removeEventListener('pointerdown', dismissHeadsUp, { capture: true });
    };
  }, [activeDocTabId, postOcrHeadsUpByTab]);

  const searchScrollNonceRef = useRef<number>(0);

  // Smoothly scroll exact search match element into view without snapping to page top when already mounted
  const scrollToSearchMatch = useCallback(
    (match: SearchMatch) => {
      if (!isRestoringViewRef.current) {
        if (viewHistoryScrollDebounceRef.current !== null) {
          window.clearTimeout(viewHistoryScrollDebounceRef.current);
          viewHistoryScrollDebounceRef.current = null;
        }
        delegatesRef.current?.recordViewHistorySnapshot('flush-departure');
      }

      const nonce = ++searchScrollNonceRef.current;
      const win = virtualWindowRef.current;
      const isPageMounted = match.pageNumber >= win.start && match.pageNumber <= win.end;
      const selector = `[data-search-match-id="${CSS.escape(match.id)}"]`;

      const findHorizontalScrollContainer = (el: HTMLElement): HTMLElement | null => {
        let curr: HTMLElement | null = el.parentElement;
        while (curr && curr !== document.body && curr !== document.documentElement) {
          const style = window.getComputedStyle(curr);
          if (/(auto|scroll|overlay)/.test(style.overflowX) && curr.scrollWidth > curr.clientWidth + 1) {
            return curr;
          }
          curr = curr.parentElement;
        }
        return null;
      };

      const findVerticalScrollContainer = (el: HTMLElement): HTMLElement | null => {
        let curr: HTMLElement | null = el.parentElement;
        while (curr && curr !== document.body && curr !== document.documentElement) {
          const style = window.getComputedStyle(curr);
          if (/(auto|scroll|overlay)/.test(style.overflowY) && curr.scrollHeight > curr.clientHeight + 1) {
            return curr;
          }
          curr = curr.parentElement;
        }
        return null;
      };

      const attemptScroll = (behavior: ScrollBehavior): boolean => {
        if (searchScrollNonceRef.current !== nonce) return true;
        const matchEl = document.querySelector<HTMLElement>(selector);
        if (matchEl) {
          delegatesRef.current?.centerHorizontalPanOnMatch?.(match.pageNumber, matchEl);

          const hContainer = findHorizontalScrollContainer(matchEl);
          const vContainer = findVerticalScrollContainer(matchEl);
          const matchRect = matchEl.getBoundingClientRect();

          let targetLeft = 0;
          if (hContainer) {
            const hRect = hContainer.getBoundingClientRect();
            const maxLeft = Math.max(0, hContainer.scrollWidth - hContainer.clientWidth);
            targetLeft = Math.max(
              0,
              Math.min(
                maxLeft,
                hContainer.scrollLeft +
                  (matchRect.left - hRect.left) -
                  (hRect.width - matchRect.width) / 2
              )
            );
          }

          let targetTop = 0;
          if (vContainer) {
            const vRect = vContainer.getBoundingClientRect();
            const maxTop = Math.max(0, vContainer.scrollHeight - vContainer.clientHeight);
            targetTop = Math.max(
              0,
              Math.min(
                maxTop,
                vContainer.scrollTop +
                  (matchRect.top - vRect.top) -
                  (vRect.height - matchRect.height) / 2
              )
            );
          }

          if (hContainer && vContainer && hContainer === vContainer) {
            hContainer.scrollTo({ left: targetLeft, top: targetTop, behavior });
          } else {
            if (hContainer) {
              hContainer.scrollTo({ left: targetLeft, behavior });
            }
            if (vContainer) {
              vContainer.scrollTo({ top: targetTop, behavior });
            }
            if (!hContainer && !vContainer) {
              matchEl.scrollIntoView({ behavior, block: 'center', inline: 'center' });
            }
          }
          const pdfVp = matchEl.closest<HTMLElement>('[data-pdf-viewport="true"]');
          if (pdfVp && !hContainer && pdfVp.scrollLeft !== 0) {
            pdfVp.scrollLeft = 0;
          }
          return true;
        }
        return false;
      };

      const isCrossPageJump = match.pageNumber !== currentPageRef.current;

      const isMatchVisibleInViewport = (): boolean => {
        const matchEl = document.querySelector<HTMLElement>(selector);
        if (!matchEl) return false;
        const vContainer = findVerticalScrollContainer(matchEl);
        if (!vContainer) return true;
        const matchRect = matchEl.getBoundingClientRect();
        const vRect = vContainer.getBoundingClientRect();
        return matchRect.top >= vRect.top && matchRect.bottom <= vRect.bottom;
      };

      const scheduleCrossPageVerify = () => {
        requestAnimationFrame(() => {
          if (searchScrollNonceRef.current !== nonce) return;
          if (!isMatchVisibleInViewport()) {
            attemptScroll('auto');
          }
          window.setTimeout(() => {
            if (searchScrollNonceRef.current !== nonce) return;
            if (!isMatchVisibleInViewport()) {
              attemptScroll('auto');
            }
          }, 75);
        });
      };

      if (isPageMounted) {
        if (isCrossPageJump) {
          setCurrentPage(match.pageNumber);
          if (!attemptScroll('auto')) {
            requestAnimationFrame(() => {
              if (searchScrollNonceRef.current !== nonce) return;
              if (!attemptScroll('auto')) {
                window.setTimeout(() => {
                  if (searchScrollNonceRef.current === nonce) {
                    attemptScroll('auto');
                  }
                }, 75);
              } else {
                scheduleCrossPageVerify();
              }
            });
          } else {
            scheduleCrossPageVerify();
          }
        } else {
          if (!attemptScroll('smooth')) {
            requestAnimationFrame(() => {
              if (!attemptScroll('smooth')) {
                window.setTimeout(() => attemptScroll('smooth'), 90);
              }
            });
          }
        }
      } else {
        delegatesRef.current?.jumpToPage(match.pageNumber, { skipHistory: true });
        requestAnimationFrame(() => {
          if (searchScrollNonceRef.current !== nonce) return;
          if (!attemptScroll('auto')) {
            window.setTimeout(() => {
              if (searchScrollNonceRef.current !== nonce) return;
              if (!attemptScroll('auto')) {
                window.setTimeout(() => {
                  if (searchScrollNonceRef.current === nonce) {
                    attemptScroll('auto');
                  }
                }, 110);
              } else {
                scheduleCrossPageVerify();
              }
            }, 90);
          } else {
            scheduleCrossPageVerify();
          }
        });
      }

      if (!isRestoringViewRef.current) {
        delegatesRef.current?.scheduleDiscreteDestinationCapture(match.pageNumber, 'Search', 450);
      }
    },
    [
      numPages,
      currentPageRef,
      delegatesRef,
      isRestoringViewRef,
      setCurrentPage,
      viewHistoryScrollDebounceRef,
      virtualWindowRef,
    ]
  );

  // Page triage & raster line callbacks from PdfPageCanvas
  const handlePageTriage = useCallback((triage: PageTriageInfo) => {
    setPageTriageByPage((prev) => {
      const existing = prev[triage.pageNumber];
      if (
        existing &&
        existing.widthPt === triage.widthPt &&
        existing.heightPt === triage.heightPt &&
        existing.hasNativeText === triage.hasNativeText &&
        existing.hasImages === triage.hasImages
      ) {
        return prev;
      }
      return { ...prev, [triage.pageNumber]: triage };
    });
  }, []);

  const handleDetectedRasterLines = useCallback(
    (pageNumber: number, lines: VectorLineSnapTarget[]) => {
      setDetectedLinesByPage((prev) => ({ ...prev, [pageNumber]: lines }));
      setOcrPageMeta((prev) => ({
        ...prev,
        [pageNumber]: {
          ...prev[pageNumber],
          pageNumber,
          ocrCompleted: prev[pageNumber]?.ocrCompleted ?? false,
          lineDetectCompleted: true,
          lineDetectAutoSkipped: false,
          lineDetectCompletedAt: Date.now(),
        },
      }));
    },
    []
  );

  // Non-blocking background OCR runner scoped cleanly per document tab
  const startBackgroundOcrJob = useCallback(
    async (
      targetTabId: string,
      targetPages: number[],
      speedMode: OcrSpeedMode,
      explicitSourceBytes?: Uint8Array,
      options?: { fromAutoScan?: boolean }
    ) => {
      const targetTab =
        activeDocTabIdRef.current === targetTabId
          ? { pdfBytes: pdfBytesRef.current ?? pdfBytes }
          : docTabsRef.current.find((t) => t.id === targetTabId);
      let sourceBytes = explicitSourceBytes ?? targetTab?.pdfBytes ?? null;
      if (!sourceBytes && targetPages.length > 0 && ensureTabBytesSyncedFromRust) {
        sourceBytes = await ensureTabBytesSyncedFromRust(targetTabId);
      }
      if (!sourceBytes || targetPages.length === 0) return;

      const sortedPages = Array.from(new Set(targetPages)).sort((a, b) => a - b);
      const jobId = `ocr-job-${targetTabId}-${Date.now()}`;
      const abortCtrl = new AbortController();
      ocrJobAbortRefs.current[targetTabId] = abortCtrl;

      setPostOcrHeadsUpByTab((prev) => {
        if (!prev[targetTabId]) return prev;
        const next = { ...prev };
        delete next[targetTabId];
        return next;
      });
      setAutoScanCompletePillByTab((prev) => {
        if (!prev[targetTabId]) return prev;
        const next = { ...prev };
        delete next[targetTabId];
        return next;
      });

      setOcrJobsByTab((prev) => ({
        ...prev,
        [targetTabId]: {
          jobId,
          tabId: targetTabId,
          pages: sortedPages,
          completedCount: 0,
          totalCount: sortedPages.length,
          activePageNumber: sortedPages[0] ?? null,
          status: 'running',
          fromAutoScan: Boolean(options?.fromAutoScan),
        },
      }));

      const engine = getOcrGeometryEngine();
      let bgLoadingTask: ReturnType<typeof createPdfJsLoadingTask> | null = null;
      let completedPagesCount = 0;

      try {
        bgLoadingTask = createPdfJsLoadingTask(sourceBytes);
        const bgDoc = await bgLoadingTask.promise;
        if (abortCtrl.signal.aborted) return;

        for (let i = 0; i < sortedPages.length; i++) {
          if (abortCtrl.signal.aborted) break;
          const pNum = sortedPages[i];
          if (pNum < 1 || pNum > bgDoc.numPages) continue;

          setOcrJobsByTab((prev) => {
            const cur = prev[targetTabId];
            if (!cur || cur.jobId !== jobId) return prev;
            return {
              ...prev,
              [targetTabId]: {
                ...cur,
                activePageNumber: pNum,
                completedCount: i,
              },
            };
          });

          const page = await bgDoc.getPage(pNum);
          if (abortCtrl.signal.aborted) break;

          const newBlocks = await engine.recognizePage({
            docKey: targetTabId,
            jobId,
            page,
            speedMode,
            spaceGapMultiplier: ocrSpaceGapMultiplierRef.current,
            force: true,
            signal: abortCtrl.signal,
          });
          const runDiag = engine.getLastRunDiagnostics?.(targetTabId, pNum) ?? null;
          try {
            page.cleanup();
          } catch {
            // ignore
          }
          if (abortCtrl.signal.aborted) break;

          if (runDiag) {
            setOcrDiagnosticsByTab((prev) => {
              const existingForPage = prev[targetTabId]?.[pNum];
              if (existingForPage) {
                setPrevOcrDiagnosticsByTab((pPrev) => ({
                  ...pPrev,
                  [targetTabId]: {
                    ...(pPrev[targetTabId] || {}),
                    [pNum]: existingForPage,
                  },
                }));
              }
              return {
                ...prev,
                [targetTabId]: {
                  ...(prev[targetTabId] || {}),
                  [pNum]: runDiag,
                },
              };
            });
            setLastOcrDiagnosticsByTab((prev) => ({
              ...prev,
              [targetTabId]: runDiag,
            }));
          }

          const pageMetaUpdate: OcrPageState = {
            ...(activeDocTabIdRef.current === targetTabId
              ? ocrPageMetaRef.current[pNum]
              : docTabsRef.current.find((t) => t.id === targetTabId)?.ocrPageMeta?.[pNum]),
            pageNumber: pNum,
            ocrCompleted: true,
            ocrSpeedMode: speedMode,
            ocrCompletedAt: Date.now(),
          };

          // Persist incrementally to active workspace if tab is active, AND to docTabs + IndexedDB
          if (activeDocTabIdRef.current === targetTabId) {
            setOcrBlocks((prev) => [...prev.filter((b) => b.pageNumber !== pNum), ...newBlocks]);
            setOcrPageMeta((prev) => ({ ...prev, [pNum]: pageMetaUpdate }));
          }

          setDocTabs((prevTabs) =>
            prevTabs.map((t) => {
              if (t.id !== targetTabId) return t;
              const nextBlocks = [
                ...(t.ocrBlocks || []).filter((b) => b.pageNumber !== pNum),
                ...newBlocks,
              ];
              const nextMeta = { ...(t.ocrPageMeta || {}), [pNum]: pageMetaUpdate };
              const updatedTab: PdfDocumentTab = {
                ...t,
                ocrBlocks: nextBlocks,
                ocrPageMeta: nextMeta,
                updatedAt: Date.now(),
              };
              void savePersistedTabState(extractTabStateForStorage(updatedTab));
              return updatedTab;
            })
          );

          completedPagesCount = i + 1;
          setOcrJobsByTab((prev) => {
            const cur = prev[targetTabId];
            if (!cur || cur.jobId !== jobId) return prev;
            return {
              ...prev,
              [targetTabId]: {
                ...cur,
                completedCount: completedPagesCount,
              },
            };
          });
        }

        if (!abortCtrl.signal.aborted) {
          setPostOcrHeadsUpByTab((prev) => ({ ...prev, [targetTabId]: true }));
          if (options?.fromAutoScan) {
            setAutoScanCompletePillByTab((prev) => ({ ...prev, [targetTabId]: true }));
          }
          showToast(
            `OCR completed for ${completedPagesCount} page${completedPagesCount === 1 ? '' : 's'}. Recognized text is now selectable & searchable.`
          );
        } else {
          showToast(
            `OCR cancelled (${completedPagesCount}/${sortedPages.length} pages completed).`
          );
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          showToast('OCR cancelled.');
        } else {
          console.error('Background OCR failed:', err);
          showToast('OCR failed to run on this document.');
        }
      } finally {
        if (ocrJobAbortRefs.current[targetTabId] === abortCtrl) {
          delete ocrJobAbortRefs.current[targetTabId];
        }
        setOcrJobsByTab((prev) => {
          if (prev[targetTabId]?.jobId !== jobId) return prev;
          const next = { ...prev };
          delete next[targetTabId];
          return next;
        });
        if (bgLoadingTask) {
          try {
            void bgLoadingTask.destroy();
          } catch {
            // ignore
          }
        }
      }
    },
    [activeDocTabIdRef, docTabsRef, pdfBytes, pdfBytesRef, setDocTabs, showToast]
  );

  // Trigger OCR: <= 5 pages runs 'accurate' automatically; > 5 pages prompts for range & speed
  const handleRunQuickOcr = useCallback(() => {
    if (
      !activeDocTabId ||
      !hasActiveDocument({
        pdfDoc,
        numPages,
        tabId: activeDocTabId,
        revision: pdfDocRevision,
      })
    ) {
      return;
    }
    if (ocrJobsByTab[activeDocTabId]) {
      showToast('OCR is already running in the background for this document.');
      return;
    }
    if (numPages <= 5) {
      const allPages = Array.from({ length: numPages }, (_, i) => i + 1);
      void startBackgroundOcrJob(activeDocTabId, allPages, 'accurate');
    } else {
      setOcrOptionsDefaultSpeedMode('accurate');
      setOcrOptionsModalOpen(true);
    }
  }, [
    pdfDoc,
    activeDocTabId,
    pdfDocRevision,
    ocrJobsByTab,
    numPages,
    startBackgroundOcrJob,
    showToast,
    setOcrOptionsModalOpen,
  ]);

  // Run an explicit OCR speed tier across the document (<=5 pages runs all pages; >5 pages opens options modal unless targetPages specified)
  const handleRunOcrSpeedMode = useCallback(
    (mode: OcrSpeedMode, targetPages?: number[]) => {
      if (
        !activeDocTabId ||
        !hasActiveDocument({
          pdfDoc,
          numPages,
          tabId: activeDocTabId,
          revision: pdfDocRevision,
        })
      ) {
        return;
      }
      if (ocrJobsByTab[activeDocTabId]) {
        showToast('OCR is already running in the background for this document.');
        return;
      }
      if (targetPages && targetPages.length > 0) {
        void startBackgroundOcrJob(activeDocTabId, targetPages, mode);
        return;
      }
      if (numPages <= 5) {
        const allPages = Array.from({ length: numPages }, (_, i) => i + 1);
        void startBackgroundOcrJob(activeDocTabId, allPages, mode);
      } else {
        setOcrOptionsDefaultSpeedMode(mode);
        setOcrOptionsModalOpen(true);
      }
    },
    [
      pdfDoc,
      activeDocTabId,
      pdfDocRevision,
      ocrJobsByTab,
      numPages,
      startBackgroundOcrJob,
      showToast,
      setOcrOptionsModalOpen,
    ]
  );

  // Form Field Recognition: geometry-aware engine reusing snapEngine vector/cell/underscore targets + OCR + raster lines
  const handleRunFormRecognition = async (request?: FormRecognitionRequest) => {
    const pageScope = request?.pageScope ?? 'current';
    const borderlessOversizePct =
      request?.options?.borderlessOversizePct ??
      toolSnapSettings['form-checkbox']?.borderlessOversizePct ??
      toolSnapSettings['form-radio']?.borderlessOversizePct ??
      DEFAULT_FORM_RECOGNITION_OPTIONS.borderlessOversizePct ??
      20;
    const options = {
      ...DEFAULT_FORM_RECOGNITION_OPTIONS,
      ...(request?.options || {}),
      borderlessOversizePct,
    };

    if (
      !options.detectTextFields &&
      !options.detectCheckboxesAndRadios &&
      !options.detectTableCells
    ) {
      showToast('Enable at least one detection category in Form Recognition options.');
      return;
    }

    const doc = pdfDoc ?? (await ensurePdfJsDoc(activeDocTabId, 'form-field-recognition'));
    if (!doc) return;

    const totalPages = Math.max(1, numPages || doc.numPages);
    const clampedCurrentPage = Math.max(1, Math.min(totalPages, currentPage));
    let targetPages: number[];
    if (pageScope === 'all') {
      targetPages = Array.from({ length: totalPages }, (_, i) => i + 1);
    } else if (pageScope === 'following') {
      targetPages = Array.from(
        { length: Math.max(0, totalPages - clampedCurrentPage + 1) },
        (_, i) => clampedCurrentPage + i
      );
    } else if (pageScope === 'custom') {
      targetPages = parseTabOrderPageRange(request?.customRange || '', totalPages);
    } else {
      targetPages = [clampedCurrentPage];
    }

    if (targetPages.length === 0) {
      showToast('Enter at least one valid page number (e.g. 2-5, 8).');
      return;
    }

    setIsBusy(true);
    try {
      const usedFieldNames = new Set<string>();
      const usedMappingNames = new Set<string>();
      for (const a of annotations) {
        if (!isFormFieldType(a.type)) continue;
        if (a.fieldName?.trim()) usedFieldNames.add(a.fieldName.trim().toLowerCase());
        if (a.formField?.mappingName?.trim()) {
          usedMappingNames.add(a.formField.mappingName.trim().toLowerCase());
        }
      }

      const recognitionToolStyles = {
        textFieldStyle: {
          ...DEFAULT_STYLE,
          ...(INITIAL_TOOL_STYLES['form-textfield'] || {}),
          ...(toolStyles['form-textfield'] || {}),
        },
        checkboxStyle: {
          ...DEFAULT_STYLE,
          ...(INITIAL_TOOL_STYLES['form-checkbox'] || {}),
          ...(toolStyles['form-checkbox'] || {}),
        },
        radioStyle: {
          ...DEFAULT_STYLE,
          ...(INITIAL_TOOL_STYLES['form-radio'] || {}),
          ...(toolStyles['form-radio'] || {}),
        },
      };

      const createdFields: PdfAnnotation[] = [];
      for (const p of targetPages) {
        const page = await doc.getPage(p);
        const existingPageAnnotations = annotations.filter((a) => a.pageNumber === p);
        const pageOcr = ocrBlocks.filter((b) => b.pageNumber === p);
        const rasterLines = detectedLinesByPageRef.current[p] || [];

        const pageFields = await recognizeFormFieldsOnPage({
          page,
          pageNumber: p,
          existingPageAnnotations,
          usedFieldNames,
          usedMappingNames,
          ocrBlocks: pageOcr,
          rasterLines,
          toolStyles: recognitionToolStyles,
          options,
        });
        if (pageFields.length > 0) {
          createdFields.push(...pageFields);
        }
      }

      if (createdFields.length > 0) {
        recordHistory();
        setAnnotations((prev) => [...prev, ...createdFields]);

        let textCount = 0;
        let checkCount = 0;
        let radioCount = 0;
        const pagesWithHits = new Set<number>();
        for (const f of createdFields) {
          pagesWithHits.add(f.pageNumber);
          if (f.type === 'form-checkbox') checkCount += 1;
          else if (f.type === 'form-radio') radioCount += 1;
          else textCount += 1;
        }
        const parts: string[] = [];
        if (textCount > 0) parts.push(`${textCount} text`);
        if (checkCount > 0) parts.push(`${checkCount} checkbox${checkCount === 1 ? '' : 'es'}`);
        if (radioCount > 0) parts.push(`${radioCount} radio`);
        const breakdown = parts.length > 0 ? ` (${parts.join(', ')})` : '';
        const scopeSuffix =
          targetPages.length === 1
            ? ` on Page ${targetPages[0]}`
            : ` across ${pagesWithHits.size} of ${targetPages.length} pages`;
        showToast(
          `Recognized ${createdFields.length} field${createdFields.length === 1 ? '' : 's'}${breakdown}${scopeSuffix}.`
        );
      } else {
        showToast(
          targetPages.length === 1
            ? `No new form fields detected on Page ${targetPages[0]}. Use Text Field or Checkbox to draw manually.`
            : `No new form fields detected across ${targetPages.length} pages.`
        );
      }
    } catch (err) {
      console.error('Form field recognition failed:', err);
      showToast('Could not analyze form fields on this document.');
    } finally {
      setIsBusy(false);
    }
  };

  // Reset searchIndexProgress and queued Enter on tab or revision change
  useEffect(() => {
    setSearchIndexProgress(null);
    pendingEnterJumpRef.current = false;
  }, [activeDocTabId, pdfDocRevision]);

  // Pre-warm native Rust search index and subscribe to indexing progress ONLY when Search opens (Ctrl+F)
  useEffect(() => {
    if (!searchOpen || !activeDocTabId) return;
    const desktop = getDesktopBridge();
    if (!desktop?.prewarmSearchIndex && !desktop?.onSearchIndexProgress) return;
    let cancelled = false;
    let unlistenProgress: (() => void) | null = null;

    if (desktop.onSearchIndexProgress) {
      void Promise.resolve(
        desktop.onSearchIndexProgress((payload) => {
          if (cancelled) return;
          const activePdfiumRev = pageRenderCache.getPdfiumDocRevision(
            activeDocTabId,
            pdfDocRevision
          );
          if (payload.docKey !== activeDocTabId || payload.revision !== activePdfiumRev) {
            return;
          }
          setSearchIndexProgress({
            indexedPages: payload.indexedPages,
            totalPages: payload.totalPages,
            done: payload.done,
          });
        })
      )
        .then((unlisten) => {
          if (typeof unlisten === 'function') {
            if (cancelled) {
              unlisten();
            } else {
              unlistenProgress = unlisten;
            }
          }
        })
        .catch(() => {
          // ignore progress listener errors
        });
    }

    if (desktop.prewarmSearchIndex) {
      void (async () => {
        try {
          const initialPdfiumRev = pageRenderCache.getPdfiumDocRevision(
            activeDocTabId,
            pdfDocRevision
          );
          await pageRenderCache.waitForPdfiumDocRegistered(activeDocTabId, initialPdfiumRev);
          if (cancelled) return;
          const activePdfiumRev = pageRenderCache.getPdfiumDocRevision(
            activeDocTabId,
            pdfDocRevision
          );
          void desktop.prewarmSearchIndex?.({
            docKey: activeDocTabId,
            revision: activePdfiumRev,
          });
        } catch {
          // ignore prewarm errors
        }
      })();
    }

    return () => {
      cancelled = true;
      if (unlistenProgress) {
        unlistenProgress();
        unlistenProgress = null;
      }
    };
  }, [searchOpen, activeDocTabId, pdfDocRevision]);

  // Search & Highlight across all pages (Native PDF text + OCR text)
  useEffect(() => {
    const desktop = getDesktopBridge();
    const canUseDesktopSearch = Boolean(activeDocTabId && desktop?.searchDocument);

    const hasNonEmptyQuery = searchQuery.trim().length > 0;
    if (!searchOpen || (!pdfDoc && !canUseDesktopSearch) || !hasNonEmptyQuery) {
      lastCompletedQueryRef.current = '';
      pendingEnterJumpRef.current = false;
      setIsSearching(false);
      setSearchMatches([]);
      setActiveMatchIdx(0);
      setSearchHasUnocrdScannedPage(false);
      return;
    }

    if (lastCompletedQueryRef.current !== searchQuery) {
      setSearchMatches([]);
      setActiveMatchIdx(0);
    }
    setIsSearching(true);

    let cancelled = false;
    const hasLeadingSpace = /^\s/.test(searchQuery);
    const hasTrailingSpace = /\s$/.test(searchQuery);
    const qCoreLower = searchQuery.trim().toLowerCase();
    const qNorm = qCoreLower.replace(/\s+/g, ' ');

    const OCR_CHAR_EXPAND_MAP: Record<string, string> = {
      '\uFB00': 'ff',
      '\uFB01': 'fi',
      '\uFB02': 'fl',
      '\uFB03': 'ffi',
      '\uFB04': 'ffl',
      '\uFB05': 'st',
      '\uFB06': 'st',
      '\u00BC': '1/4',
      '\u00BD': '1/2',
      '\u00BE': '3/4',
      '\u2153': '1/3',
      '\u2154': '2/3',
      '\u215B': '1/8',
      '\u215C': '3/8',
      '\u215D': '5/8',
      '\u215E': '7/8',
      '\u2018': "'",
      '\u2019': "'",
      '\u201A': "'",
      '\u201B': "'",
      '\u2032': "'",
      '\u2035': "'",
      '\u00B4': "'",
      '\u0060': "'",
      '\u201C': '"',
      '\u201D': '"',
      '\u201E': '"',
      '\u201F': '"',
      '\u2033': '"',
      '\u2036': '"',
      '\u2010': '-',
      '\u2011': '-',
      '\u2012': '-',
      '\u2013': '-',
      '\u2014': '-',
      '\u2015': '-',
      '\u2212': '-',
      '\uFE58': '-',
      '\uFE63': '-',
      '\uFF0D': '-',
      '\u00AD': '-',
    };

    function foldOcrChar(ch: string): string {
      const lower = ch.toLowerCase();
      if (lower === 'o' || lower === '0') return '0';
      if (lower === 'l' || lower === 'i' || lower === '1') return '1';
      return lower;
    }

    function normalizeOcrStringWithMap(raw: string): {
      norm: string;
      normToRawStart: number[];
      normToRawEnd: number[];
    } {
      let norm = '';
      const normToRawStart: number[] = [];
      const normToRawEnd: number[] = [];
      let prevWasSpace = false;

      for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (/\s/.test(ch) || ch === '\u00A0') {
          if (!prevWasSpace && norm.length > 0) {
            norm += ' ';
            normToRawStart.push(i);
            normToRawEnd.push(i + 1);
            prevWasSpace = true;
          } else if (prevWasSpace && normToRawEnd.length > 0) {
            normToRawEnd[normToRawEnd.length - 1] = i + 1;
          }
          continue;
        }
        prevWasSpace = false;
        const expanded = OCR_CHAR_EXPAND_MAP[ch] ?? ch;
        for (let k = 0; k < expanded.length; k++) {
          norm += foldOcrChar(expanded[k]);
          normToRawStart.push(i);
          normToRawEnd.push(i + 1);
        }
      }

      if (norm.endsWith(' ')) {
        norm = norm.slice(0, -1);
        normToRawStart.pop();
        normToRawEnd.pop();
      }
      return { norm, normToRawStart, normToRawEnd };
    }

    function normalizeOcrQueryText(qStr: string): string {
      return normalizeOcrStringWithMap(qStr.trim()).norm;
    }

    const NUMERAL_TO_WORD: Record<string, string> = {
      '0': 'zero',
      '1': 'one',
      '2': 'two',
      '3': 'three',
      '4': 'four',
      '5': 'five',
      '6': 'six',
      '7': 'seven',
      '8': 'eight',
      '9': 'nine',
      '10': 'ten',
      '11': 'eleven',
      '12': 'twelve',
      '13': 'thirteen',
      '14': 'fourteen',
      '15': 'fifteen',
      '16': 'sixteen',
      '17': 'seventeen',
      '18': 'eighteen',
      '19': 'nineteen',
      '20': 'twenty',
      '30': 'thirty',
      '40': 'forty',
      '50': 'fifty',
      '60': 'sixty',
      '70': 'seventy',
      '80': 'eighty',
      '90': 'ninety',
      '100': 'hundred',
      '1st': 'first',
      '2nd': 'second',
      '3rd': 'third',
      '4th': 'fourth',
      '5th': 'fifth',
      '6th': 'sixth',
      '7th': 'seventh',
      '8th': 'eighth',
      '9th': 'ninth',
      '10th': 'tenth',
      '11th': 'eleventh',
      '12th': 'twelfth',
    };

    const TENS_WORDS: Record<number, string> = {
      20: 'twenty',
      30: 'thirty',
      40: 'forty',
      50: 'fifty',
      60: 'sixty',
      70: 'seventy',
      80: 'eighty',
      90: 'ninety',
    };
    for (let t = 20; t <= 90; t += 10) {
      for (let u = 1; u <= 9; u++) {
        const numKey = String(t + u);
        NUMERAL_TO_WORD[numKey] = `${TENS_WORDS[t]}-${NUMERAL_TO_WORD[String(u)]}`;
      }
    }

    const WORD_TO_NUMERAL: Record<string, string> = {};
    for (const [numStr, wordStr] of Object.entries(NUMERAL_TO_WORD)) {
      WORD_TO_NUMERAL[wordStr] = numStr;
      if (wordStr.includes('-')) {
        WORD_TO_NUMERAL[wordStr.replace(/-/g, ' ')] = numStr;
      }
    }

    type OcrQueryVariant = {
      patternRegex: RegExp;
      requireLeadingWordBoundary: boolean;
      requireTrailingWordBoundary: boolean;
    };

    function isOcrWordChar(ch: string | undefined): boolean {
      if (!ch) return false;
      return /[a-z0-9]/i.test(ch);
    }

    function escapeRegExpChar(ch: string): string {
      return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function buildTolerantOcrPattern(normQuery: string): RegExp | null {
      if (!normQuery) return null;
      let pattern = '';
      for (let i = 0; i < normQuery.length; i++) {
        const ch = normQuery[i];
        if (ch === ' ' || ch === '-') {
          pattern += '[\\s\\-]*';
        } else {
          pattern += escapeRegExpChar(ch);
          const nextCh = normQuery[i + 1];
          if (nextCh && nextCh !== ' ' && nextCh !== '-') {
            pattern += '(?:-\\s*)?';
          }
        }
      }
      try {
        return new RegExp(pattern, 'g');
      } catch {
        return null;
      }
    }

    function buildOcrQueryVariants(rawQueryStr: string): OcrQueryVariant[] {
      const trimmed = rawQueryStr.trim();
      if (!trimmed) return [];
      const variants: OcrQueryVariant[] = [];
      const seenNorm = new Set<string>();

      const addVariant = (
        qText: string,
        reqLead: boolean,
        reqTrail: boolean
      ) => {
        const normQ = normalizeOcrQueryText(qText);
        if (!normQ) return;
        const key = `${normQ}|${reqLead ? 1 : 0}|${reqTrail ? 1 : 0}`;
        if (seenNorm.has(key)) return;
        seenNorm.add(key);
        const rx = buildTolerantOcrPattern(normQ);
        if (rx) {
          variants.push({
            patternRegex: rx,
            requireLeadingWordBoundary: reqLead,
            requireTrailingWordBoundary: reqTrail,
          });
        }
      };

      // 1. Primary query with explicit leading/trailing space word-boundary rules
      addVariant(trimmed, hasLeadingSpace, hasTrailingSpace);

      // 2. Numeral <-> spelled-out-word expansions (with word boundaries on converted variants)
      const lowerTrimmed = trimmed.toLowerCase().replace(/\s+/g, ' ');
      if (NUMERAL_TO_WORD[lowerTrimmed]) {
        addVariant(NUMERAL_TO_WORD[lowerTrimmed], true, true);
      }
      if (WORD_TO_NUMERAL[lowerTrimmed]) {
        addVariant(WORD_TO_NUMERAL[lowerTrimmed], true, true);
      }

      const tokens = lowerTrimmed.split(/(\s+|-)/);
      if (tokens.length > 1) {
        let changedToWords = false;
        const wordTokens = tokens.map((tok) => {
          if (NUMERAL_TO_WORD[tok]) {
            changedToWords = true;
            return NUMERAL_TO_WORD[tok];
          }
          return tok;
        });
        if (changedToWords) {
          addVariant(wordTokens.join(''), true, true);
        }

        let changedToNums = false;
        const numTokens = tokens.map((tok) => {
          if (WORD_TO_NUMERAL[tok]) {
            changedToNums = true;
            return WORD_TO_NUMERAL[tok];
          }
          return tok;
        });
        if (changedToNums) {
          addVariant(numTokens.join(''), true, true);
        }
      }

      return variants;
    }

    const ocrQueryVariants = buildOcrQueryVariants(searchQuery);

    function findVariantSpansInRawText(
      rawText: string,
      variants: OcrQueryVariant[]
    ): Array<{ rawStart: number; rawEnd: number }> {
      if (!rawText || variants.length === 0) return [];
      const { norm, normToRawStart, normToRawEnd } = normalizeOcrStringWithMap(rawText);
      if (!norm) return [];

      const spans: Array<{ rawStart: number; rawEnd: number }> = [];
      const seenSpan = new Set<string>();

      for (let vIdx = 0; vIdx < variants.length; vIdx++) {
        const variant = variants[vIdx];
        const rx = variant.patternRegex;
        rx.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = rx.exec(norm)) !== null) {
          const mStart = match.index;
          const mLen = match[0].length;
          if (mLen === 0) {
            rx.lastIndex = mStart + 1;
            continue;
          }
          const mEnd = mStart + mLen;

          if (variant.requireLeadingWordBoundary) {
            const prevCh = mStart > 0 ? norm[mStart - 1] : undefined;
            if (isOcrWordChar(prevCh)) {
              rx.lastIndex = mStart + 1;
              continue;
            }
          }
          if (variant.requireTrailingWordBoundary) {
            const nextCh = mEnd < norm.length ? norm[mEnd] : undefined;
            if (isOcrWordChar(nextCh)) {
              rx.lastIndex = mStart + 1;
              continue;
            }
          }

          const rawStart = normToRawStart[mStart] ?? 0;
          const rawEnd = normToRawEnd[mEnd - 1] ?? rawText.length;
          const spanKey = `${rawStart}:${rawEnd}`;
          if (!seenSpan.has(spanKey) && rawEnd > rawStart) {
            seenSpan.add(spanKey);
            spans.push({ rawStart, rawEnd });
          }
          rx.lastIndex = mStart + Math.max(1, mLen);
        }
      }

      spans.sort((a, b) => a.rawStart - b.rawStart || a.rawEnd - b.rawEnd);
      return spans;
    }

    function findOcrMatchesForPage(p: number, pageOcr: OcrResultBlock[]): SearchMatch[] {
      const ocrHits: SearchMatch[] = [];
      if (ocrQueryVariants.length === 0 || pageOcr.length === 0) return ocrHits;

      // 1. Per-block matches (captures every occurrence inside a multi-word block)
      pageOcr.forEach((b, idx) => {
        const normText = b.text.replace(/\s+/g, ' ').trim();
        if (!normText) return;
        const len = Math.max(1, normText.length);
        const spans = findVariantSpansInRawText(normText, ocrQueryVariants);
        for (let occ = 0; occ < spans.length; occ++) {
          const { rawStart, rawEnd } = spans[occ];
          const spanLen = Math.max(1, rawEnd - rawStart);
          const startFrac = rawStart / len;
          const spanFrac = Math.max(0.015, spanLen / len);
          const hitX = Math.max(0, Math.min(0.995, b.x + startFrac * b.width));
          const hitW = Math.min(1 - hitX, Math.max(0.008, spanFrac * b.width));
          ocrHits.push({
            id: `match-ocr-${p}-${idx}-${occ}-${b.id}`,
            pageNumber: p,
            text: normText.slice(rawStart, rawEnd),
            source: 'ocr',
            x: hitX,
            y: b.y,
            width: hitW,
            height: b.height,
          });
        }
      });

      // 2. Multi-block same-line & cross-line-break phrase matches
      if (pageOcr.length > 1) {
        type OcrLineBucket = { items: typeof pageOcr; avgCy: number; avgH: number };
        const sortedOcr = [...pageOcr].sort(
          (a, b) => a.y + a.height * 0.5 - (b.y + b.height * 0.5) || a.x - b.x
        );
        const lines: OcrLineBucket[] = [];
        for (const b of sortedOcr) {
          const cy = b.y + b.height * 0.5;
          const matchedLine =
            typeof b.lineIndex === 'number'
              ? lines.find((l) => l.items[0]?.lineIndex === b.lineIndex)
              : lines.find(
                  (l) => Math.abs(l.avgCy - cy) <= Math.max(l.avgH, b.height) * 0.55
                );
          if (matchedLine) {
            matchedLine.items.push(b);
            const n = matchedLine.items.length;
            matchedLine.avgCy =
              matchedLine.items.reduce((s, it) => s + it.y + it.height * 0.5, 0) / n;
            matchedLine.avgH =
              matchedLine.items.reduce((s, it) => s + it.height, 0) / n;
          } else {
            lines.push({ items: [b], avgCy: cy, avgH: b.height });
          }
        }

        lines.forEach((line) => {
          line.items.sort((a, b) => a.x - b.x);
        });

        const orderedBlocks: Array<(typeof pageOcr)[number]> = [];
        for (const line of lines) {
          for (const b of line.items) {
            orderedBlocks.push(b);
          }
        }

        const chunks: Array<{
          b: (typeof pageOcr)[number];
          normText: string;
          start: number;
          end: number;
        }> = [];
        let joined = '';
        for (const b of orderedBlocks) {
          const normText = b.text.replace(/\s+/g, ' ').trim();
          if (!normText) continue;
          if (joined.length > 0) {
            joined += ' ';
          }
          const start = joined.length;
          joined += normText;
          chunks.push({ b, normText, start, end: joined.length });
        }

        const multiSpans = findVariantSpansInRawText(joined, ocrQueryVariants);
        let spanOcc = 0;
        for (let sIdx = 0; sIdx < multiSpans.length; sIdx++) {
          const { rawStart: mStart, rawEnd: mEnd } = multiSpans[sIdx];
          const covered = chunks.filter((c) => c.end > mStart && c.start < mEnd);
          if (covered.length >= 2) {
            const first = covered[0];
            const last = covered[covered.length - 1];
            const firstOffset = Math.max(0, mStart - first.start);
            const lastOffset = Math.min(last.normText.length, mEnd - last.start);
            const x0 =
               covered.length === 2 &&
              Math.abs(
                first.b.y + first.b.height * 0.5 - (last.b.y + last.b.height * 0.5)
              ) <=
                Math.max(first.b.height, last.b.height) * 0.65
                ? first.b.x +
                  (firstOffset / Math.max(1, first.normText.length)) * first.b.width
                : Math.min(...covered.map((c) => c.b.x));
            const x1 =
              covered.length === 2 &&
              Math.abs(
                first.b.y + first.b.height * 0.5 - (last.b.y + last.b.height * 0.5)
              ) <=
                Math.max(first.b.height, last.b.height) * 0.65
                ? last.b.x +
                  (lastOffset / Math.max(1, last.normText.length)) * last.b.width
                : Math.max(...covered.map((c) => c.b.x + c.b.width));
            const y0 = Math.min(...covered.map((c) => c.b.y));
            const y1 = Math.max(...covered.map((c) => c.b.y + c.b.height));
            ocrHits.push({
              id: `match-ocr-span-${p}-${spanOcc}`,
              pageNumber: p,
              text: joined.slice(mStart, mEnd),
              source: 'ocr',
              x: Math.max(0, x0),
              y: Math.max(0, y0),
              width: Math.min(1 - Math.max(0, x0), Math.max(0.008, x1 - x0)),
              height: Math.min(1 - Math.max(0, y0), Math.max(0.006, y1 - y0)),
            });
            spanOcc++;
          }
        }
      }

      ocrHits.sort((a, b) => a.y - b.y || a.x - b.x);
      return ocrHits;
    }

    async function runSearch() {
      const hits: SearchMatch[] = [];
      let foundUnocrdScanned = false;

      const docTabKey = activeDocTabId || 'default';

      if (activeDocTabId && desktop?.searchDocument) {
        try {
          const initialPdfiumRev = pageRenderCache.getPdfiumDocRevision(
            activeDocTabId,
            pdfDocRevision
          );
          await pageRenderCache.waitForPdfiumDocRegistered(activeDocTabId, initialPdfiumRev);
          if (cancelled) return;
          const activePdfiumRev = pageRenderCache.getPdfiumDocRevision(
            activeDocTabId,
            pdfDocRevision
          );
          const res = await desktop.searchDocument({
            docKey: activeDocTabId,
            revision: activePdfiumRev,
            query: searchQuery,
            caseSensitive: false,
          });
          if (cancelled) return;

          const nativeByPage = new Map<number, SearchMatch[]>();
          const rawMatches = Array.isArray(res.matches) ? res.matches : [];
          for (let idx = 0; idx < rawMatches.length; idx++) {
            const m = rawMatches[idx];
            const matchObj: SearchMatch = {
              id: `match-nat-${m.pageNumber}-${idx}`,
              pageNumber: m.pageNumber,
              text: m.text,
              source: 'native',
              x: m.x,
              y: m.y,
              width: m.width,
              height: m.height,
            };
            let list = nativeByPage.get(m.pageNumber);
            if (!list) {
              list = [];
              nativeByPage.set(m.pageNumber, list);
            }
            list.push(matchObj);
          }

          const ocrByPage = new Map<number, OcrResultBlock[]>();
          for (let i = 0; i < ocrBlocks.length; i++) {
            const b = ocrBlocks[i];
            let list = ocrByPage.get(b.pageNumber);
            if (!list) {
              list = [];
              ocrByPage.set(b.pageNumber, list);
            }
            list.push(b);
          }

          const pagesWithHits = Array.from(
            new Set<number>([...nativeByPage.keys(), ...ocrByPage.keys()])
          ).sort((a, b) => a - b);

          for (let i = 0; i < pagesWithHits.length; i++) {
            const p = pagesWithHits[i];
            const natList = nativeByPage.get(p);
            if (natList && natList.length > 0) {
              hits.push(...natList);
            }
            const pageOcr = ocrByPage.get(p);
            if (pageOcr && pageOcr.length > 0) {
              hits.push(...findOcrMatchesForPage(p, pageOcr));
            }
          }

          const lowTextPages = Array.isArray(res.lowTextPages) ? res.lowTextPages : [];
          for (let i = 0; i < lowTextPages.length; i++) {
            const p = lowTextPages[i];
            const pageMeta = ocrPageMetaRef.current[p];
            const hasPageOcr = Boolean(ocrByPage.get(p)?.length);
            if (!pageMeta?.ocrCompleted && !hasPageOcr) {
              foundUnocrdScanned = true;
              break;
            }
          }

          if (!cancelled) {
            const hadPendingEnter = pendingEnterJumpRef.current;
            pendingEnterJumpRef.current = false;
            lastCompletedQueryRef.current = searchQuery;
            setIsSearching(false);
            setSearchIndexProgress((prev) =>
              prev && !prev.done
                ? {
                    ...prev,
                    indexedPages: prev.totalPages || prev.indexedPages,
                    done: true,
                  }
                : prev
            );
            setSearchHasUnocrdScannedPage(foundUnocrdScanned);
            setSearchMatches(hits);
            if (hits.length > 0) {
              const curPage = currentPageRef.current;
              const firstFromCurrent = hits.findIndex((m) => m.pageNumber >= curPage);
              const startIdx = firstFromCurrent >= 0 ? firstFromCurrent : 0;
              setActiveMatchIdx(startIdx);
              scrollToSearchMatch(hits[startIdx]);
              if (hadPendingEnter) {
                requestAnimationFrame(() => {
                  scrollToSearchMatch(hits[startIdx]);
                });
              }
            } else {
              setActiveMatchIdx(0);
            }
          }
          return;
        } catch (err) {
          console.warn('[Stage9A] desktop searchDocument fallback:', err);
          // Fall back cleanly to PDF.js search loop if desktop searchDocument fails
          if (cancelled) return;
        }
      }

      const docForSearch = pdfDoc ?? (await ensurePdfJsDoc(activeDocTabId, 'document-search-fallback'));
      if (!docForSearch) {
        if (!cancelled) {
          lastCompletedQueryRef.current = searchQuery;
          setIsSearching(false);
          setSearchHasUnocrdScannedPage(false);
          setSearchMatches([]);
          setActiveMatchIdx(0);
        }
        return;
      }

      for (let p = 1; p <= docForSearch.numPages; p++) {
        if (cancelled) return;
        let pageData = getPageUniversalData(docTabKey, pdfDocRevision, p);
        if (!pageData) {
          const page = await docForSearch.getPage(p);
          if (cancelled) return;
          pageData = await buildPageUniversalData(page, p, docTabKey, pdfDocRevision);

          const win = virtualWindowRef.current;
          if (p < win.start || p > win.end) {
            try {
              page.cleanup();
            } catch {
              // ignore
            }
          }
          if (cancelled) return;
        }

        const nativeCharCount = pageData.nativeCharCount;
        const pageW = Math.max(1, pageData.width);
        const pageH = Math.max(1, pageData.height);
        const textItems = pageData.textItems;

        for (let i = 0; i < textItems.length; i++) {
          const it = textItems[i];
          if (it.strLower.includes(qCoreLower)) {
            const h = Math.max(9, it.fontSizePt);
            const itemW = it.rawWidth > 0 ? it.rawWidth : it.width;
            const angleDeg = Number.isFinite(it.angleDeg) ? it.angleDeg : 0;
            const isVertical = Math.abs(Math.abs(angleDeg) - 90) <= 45;
            if (isVertical) {
              const xPt = angleDeg < 0 ? it.x - h : it.x;
              const yPt = angleDeg < 0 ? it.y - itemW : it.y;
              const xNorm = Math.max(0, Math.min(1, xPt / pageW));
              const yNorm = Math.max(0, Math.min(1, yPt / pageH));
              hits.push({
                id: `match-nat-${p}-${i}`,
                pageNumber: p,
                text: it.str,
                source: 'native',
                x: xNorm,
                y: yNorm,
                width: Math.min(1 - xNorm, (h * 1.2) / pageW),
                height: Math.min(1 - yNorm, Math.max(0.02, itemW / pageH)),
              });
            } else {
              const xNorm = Math.max(0, Math.min(1, it.x / pageW));
              const yNorm = Math.max(0, Math.min(1, (it.y - h) / pageH));
              hits.push({
                id: `match-nat-${p}-${i}`,
                pageNumber: p,
                text: it.str,
                source: 'native',
                x: xNorm,
                y: yNorm,
                width: Math.min(1 - xNorm, Math.max(0.02, itemW / pageW)),
                height: Math.min(1 - yNorm, (h * 1.2) / pageH),
              });
            }
          }
        }

        // Search recognized OCR blocks on this page (with multi-hit sub-rects & same-line phrase support)
        const pageOcr = ocrBlocks.filter((b) => b.pageNumber === p);
        if (qNorm.length > 0 && pageOcr.length > 0) {
          hits.push(...findOcrMatchesForPage(p, pageOcr));
        }

        // Detect whether page is an un-OCR'd scanned page
        const triage = pageTriageByPageRef.current[p];
        const pageMeta = ocrPageMetaRef.current[p];
        const ocrDone = Boolean(pageMeta?.ocrCompleted) || pageOcr.length > 0;
        const hasImages = triage ? triage.hasImages : nativeCharCount < 8;
        if (nativeCharCount < 8 && hasImages && !ocrDone) {
          foundUnocrdScanned = true;
        }
      }

      if (!cancelled) {
        const hadPendingEnter = pendingEnterJumpRef.current;
        pendingEnterJumpRef.current = false;
        lastCompletedQueryRef.current = searchQuery;
        setIsSearching(false);
        setSearchHasUnocrdScannedPage(foundUnocrdScanned);
        setSearchMatches(hits);
        if (hits.length > 0) {
          const curPage = currentPageRef.current;
          const firstFromCurrent = hits.findIndex((m) => m.pageNumber >= curPage);
          const startIdx = firstFromCurrent >= 0 ? firstFromCurrent : 0;
          setActiveMatchIdx(startIdx);
          scrollToSearchMatch(hits[startIdx]);
          if (hadPendingEnter) {
            requestAnimationFrame(() => {
              scrollToSearchMatch(hits[startIdx]);
            });
          }
        } else {
          setActiveMatchIdx(0);
        }
      }
    }

    const timer = setTimeout(runSearch, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    searchOpen,
    searchQuery,
    pdfDoc,
    activeDocTabId,
    pdfDocRevision,
    ocrBlocks,
    ocrPageMeta,
    scrollToSearchMatch,
    currentPageRef,
    virtualWindowRef,
  ]);

  const handleConvertMatchesToHighlights = () => {
    if (searchMatches.length === 0) return;
    const added: PdfAnnotation[] = searchMatches.map((m, idx) => ({
      id: `hl-search-${Date.now()}-${idx}`,
      type: 'highlight',
      pageNumber: m.pageNumber,
      x: m.x,
      y: m.y,
      width: m.width,
      height: m.height,
      text: m.text,
      style: { ...activeStyle, fillColor: '#FFED00', opacity: 1 },
      createdAt: Date.now(),
    }));
    recordHistory();
    setAnnotations((prev) => [...prev, ...added]);
    showToast(`Added ${added.length} persistent highlight annotation(s).`);
  };

  return {
    searchQuery,
    setSearchQuery,
    searchMatches,
    setSearchMatches,
    activeMatchIdx,
    setActiveMatchIdx,
    isSearching,
    lastCompletedQueryRef,
    searchIndexProgress,
    pendingEnterJumpRef,
    queueJumpOnSearchReady,
    searchFocusNonce,
    setSearchFocusNonce,
    searchHasUnocrdScannedPage,
    setSearchHasUnocrdScannedPage,
    ocrOptionsDefaultSpeedMode,
    setOcrOptionsDefaultSpeedMode,
    ocrBlocks,
    setOcrBlocks,
    ocrBlocksRef,
    ocrPageMeta,
    setOcrPageMeta,
    ocrPageMetaRef,
    detectedLinesByPage,
    setDetectedLinesByPage,
    detectedLinesByPageRef,
    pageTriageByPage,
    setPageTriageByPage,
    pageTriageByPageRef,
    ocrJobsByTab,
    setOcrJobsByTab,
    ocrJobsByTabRef,
    postOcrHeadsUpByTab,
    setPostOcrHeadsUpByTab,
    autoScanCompletePillByTab,
    setAutoScanCompletePillByTab,
    ocrDiagnosticsByTab,
    setOcrDiagnosticsByTab,
    prevOcrDiagnosticsByTab,
    setPrevOcrDiagnosticsByTab,
    lastOcrDiagnosticsByTab,
    setLastOcrDiagnosticsByTab,
    ocrSpaceGapMultiplier,
    setOcrSpaceGapMultiplier,
    ocrSpaceGapMultiplierRef,
    showRasterLineDebugOverlay,
    setShowRasterLineDebugOverlay,
    cancelOcrJobForTab,
    scrollToSearchMatch,
    handlePageTriage,
    handleDetectedRasterLines,
    startBackgroundOcrJob,
    handleRunQuickOcr,
    handleRunOcrSpeedMode,
    handleRunFormRecognition,
    handleConvertMatchesToHighlights,
  };
}
