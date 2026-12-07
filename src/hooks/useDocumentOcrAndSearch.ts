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
  VectorLineSnapTarget,
} from '../types/pdf';
import { getOcrGeometryEngine } from '../utils/ocrEngine';
import { createPdfJsLoadingTask } from '../utils/pdfJsConfig';
import { extractTabStateForStorage } from '../utils/workspacePersistence';
import { buildPageUniversalData, getPageUniversalData } from '../utils/pageDataHub';
import { savePersistedTabState } from '../utils/appHelpers';
import { getDesktopBridge } from '../utils/desktopBridge';
import { pageRenderCache } from '../utils/pageRenderCache';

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
  setActiveTool: React.Dispatch<React.SetStateAction<ToolId>>;
  setIsBusy: React.Dispatch<React.SetStateAction<boolean>>;
  recordHistory: () => void;
  showToast: (msg: string, action?: { label: string; onClick: () => void } | null) => void;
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
  setActiveTool,
  setIsBusy,
  recordHistory,
  showToast,
  delegatesRef,
}: UseDocumentOcrAndSearchParams) {
  // Search & Highlight
  const [searchQuery, setSearchQueryState] = useState<string>('');
  const [searchMatches, setSearchMatches] = useState<SearchMatch[]>([]);
  const [activeMatchIdx, setActiveMatchIdx] = useState<number>(0);
  const [isSearching, setIsSearching] = useState<boolean>(false);
  const lastCompletedQueryRef = useRef<string>('');
  const [searchFocusNonce, setSearchFocusNonce] = useState<number>(0);
  const [searchHasUnocrdScannedPage, setSearchHasUnocrdScannedPage] = useState<boolean>(false);

  const setSearchQuery = useCallback<React.Dispatch<React.SetStateAction<string>>>(
    (action) => {
      setSearchQueryState((prev) => {
        const next = typeof action === 'function' ? action(prev) : action;
        if (next.trim() !== prev.trim()) {
          setSearchMatches([]);
          setActiveMatchIdx(0);
          setIsSearching(Boolean(next.trim()));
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

      const attemptScroll = (): boolean => {
        if (searchScrollNonceRef.current !== nonce) return true;
        const matchEl = document.querySelector<HTMLElement>(selector);
        if (matchEl) {
          matchEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
          return true;
        }
        return false;
      };

      if (isPageMounted) {
        if (match.pageNumber !== currentPageRef.current) {
          setCurrentPage(match.pageNumber);
        }
        if (!attemptScroll()) {
          requestAnimationFrame(() => {
            if (!attemptScroll()) {
              window.setTimeout(attemptScroll, 90);
            }
          });
        }
      } else {
        delegatesRef.current?.jumpToPage(match.pageNumber, { skipHistory: true });
        requestAnimationFrame(() => {
          if (!attemptScroll()) {
            window.setTimeout(() => {
              if (!attemptScroll()) {
                window.setTimeout(attemptScroll, 110);
              }
            }, 90);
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
      explicitSourceBytes?: Uint8Array
    ) => {
      const targetTab =
        activeDocTabIdRef.current === targetTabId
          ? { pdfBytes: pdfBytesRef.current ?? pdfBytes }
          : docTabsRef.current.find((t) => t.id === targetTabId);
      const sourceBytes = explicitSourceBytes ?? targetTab?.pdfBytes;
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
    if (!pdfDoc || !activeDocTabId) return;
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
    ocrJobsByTab,
    numPages,
    startBackgroundOcrJob,
    showToast,
    setOcrOptionsModalOpen,
  ]);

  // Run an explicit OCR speed tier across the document (<=5 pages runs all pages; >5 pages opens options modal unless targetPages specified)
  const handleRunOcrSpeedMode = useCallback(
    (mode: OcrSpeedMode, targetPages?: number[]) => {
      if (!pdfDoc || !activeDocTabId) return;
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
      ocrJobsByTab,
      numPages,
      startBackgroundOcrJob,
      showToast,
      setOcrOptionsModalOpen,
    ]
  );

  // Form Field Recognition: combines native text + OCR text blocks + detected raster lines
  const handleRunFormRecognition = async () => {
    if (!pdfDoc) return;
    setIsBusy(true);
    try {
      const page = await pdfDoc.getPage(currentPage);
      const vp = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent();

      const labelRegex =
        /(name|date|department|email|address|signature|notes|comments|phone|title|company|amount|total|account|id)\s*:?/i;
      const createdFields: PdfAnnotation[] = [];

      const pushFieldIfNew = (
        fieldX: number,
        fieldY: number,
        fieldW: number,
        fieldH: number,
        cleanName: string,
        suffix: string
      ) => {
        const clampedX = Math.max(0.03, Math.min(0.9, fieldX));
        const clampedY = Math.max(0.03, Math.min(0.95, fieldY));
        const clampedW = Math.max(0.08, Math.min(0.94 - clampedX, fieldW));
        const clampedH = Math.max(0.02, Math.min(0.15, fieldH));
        const duplicate = [...annotations, ...createdFields].some(
          (a) =>
            a.type === 'form-textfield' &&
            a.pageNumber === currentPage &&
            Math.abs(a.x - clampedX) < 0.03 &&
            Math.abs(a.y - clampedY) < 0.025
        );
        if (!duplicate) {
          createdFields.push({
            id: `form-rec-${Date.now()}-${suffix}`,
            type: 'form-textfield',
            pageNumber: currentPage,
            x: clampedX,
            y: clampedY,
            width: clampedW,
            height: clampedH,
            fieldName: cleanName || `Field_${createdFields.length + 1}`,
            text: '',
            style: { ...activeStyle },
            createdAt: Date.now(),
          });
        }
      };

      // 1. Native PDF text labels
      textContent.items.forEach((item, idx) => {
        if (!('str' in item)) return;
        const str = item.str.trim();
        if (
          !/(name|date|department|email|address|signature|notes|comments|phone|title|company)\s*:/i.test(
            str
          )
        ) {
          return;
        }
        const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
        const h = Math.max(10, Math.hypot(tx[2], tx[3]));
        const fieldX = Math.max(0.05, Math.min(0.7, tx[4] / vp.width));
        const fieldY = Math.max(0.05, Math.min(0.92, (tx[5] + 4) / vp.height));
        const fieldW = Math.min(0.88 - fieldX, Math.max(0.22, (item.width + 80) / vp.width));
        const fieldH = Math.max(0.026, (h * 1.9) / vp.height);
        pushFieldIfNew(
          fieldX,
          fieldY,
          fieldW,
          fieldH,
          str.replace(/[:_]/g, '').trim(),
          `nat-${idx}`
        );
      });

      // 2. Recognized OCR text labels on scanned pages + nearby raster lines
      const pageOcr = ocrBlocks.filter((b) => b.pageNumber === currentPage);
      const rasterLines = (detectedLinesByPageRef.current[currentPage] || []).filter(
        (l) => l.orientation === 'h'
      );

      pageOcr.forEach((b, idx) => {
        const str = b.text.trim();
        if (!str.endsWith(':') && !labelRegex.test(str)) return;
        const labelRightPt = (b.x + b.width) * vp.width;
        const labelMidYPt = (b.y + b.height * 0.5) * vp.height;
        const labelBotPt = (b.y + b.height) * vp.height;

        // Check for a horizontal raster underline right beside or immediately below the label
        const adjacentLine = rasterLines.find(
          (l) =>
            l.endPt - l.startPt >= 36 &&
            ((l.startPt >= labelRightPt - 10 && Math.abs(l.posPt - labelBotPt) <= 10) ||
              (l.startPt >= b.x * vp.width - 12 &&
                l.posPt > labelMidYPt &&
                l.posPt <= labelBotPt + 24))
        );

        if (adjacentLine) {
          const fxPt = Math.max(adjacentLine.startPt, labelRightPt + 4);
          const fwPt = Math.max(48, adjacentLine.endPt - fxPt);
          const fhPt = Math.max(16, b.height * vp.height * 1.4);
          pushFieldIfNew(
            fxPt / vp.width,
            (adjacentLine.posPt - fhPt) / vp.height,
            fwPt / vp.width,
            fhPt / vp.height,
            str.replace(/[:_]/g, '').trim(),
            `ocr-line-${idx}`
          );
        } else if (str.endsWith(':')) {
          const fx = Math.min(0.75, b.x + b.width + 0.015);
          const fh = Math.max(0.025, b.height * 1.35);
          pushFieldIfNew(
            fx,
            b.y,
            Math.max(0.18, 0.88 - fx),
            fh,
            str.replace(/[:_]/g, '').trim(),
            `ocr-${idx}`
          );
        }
      });

      // 3. Standalone horizontal raster lines on scanned forms (long fill-in blanks without matched label)
      rasterLines.forEach((l, idx) => {
        const lenPt = l.endPt - l.startPt;
        if (lenPt < 65) return;
        const fx = l.startPt / vp.width;
        const fh = 18 / vp.height;
        const fy = (l.posPt - 18) / vp.height;
        const fw = lenPt / vp.width;
        if (fy < 0.03 || fy > 0.94) return;
        pushFieldIfNew(fx, fy, fw, fh, `Field_${createdFields.length + 1}`, `rline-${idx}`);
      });

      if (createdFields.length > 0) {
        recordHistory();
        setAnnotations((prev) => [...prev, ...createdFields]);
        setActiveTool('annot-select');
        showToast(`Recognized and created ${createdFields.length} interactive form field(s).`);
      } else {
        showToast(
          'No new form field labels or lines detected on this page. Use Text Field to draw manually.'
        );
      }
    } catch (err) {
      console.error('Form field recognition failed:', err);
      showToast('Could not analyze form fields on this page.');
    } finally {
      setIsBusy(false);
    }
  };

  // Search & Highlight across all pages (Native PDF text + OCR text)
  useEffect(() => {
    const desktop = getDesktopBridge();
    const canUseDesktopSearch = Boolean(activeDocTabId && desktop?.searchDocument);

    const rawTrimmedQuery = searchQuery.trim();
    if (!searchOpen || (!pdfDoc && !canUseDesktopSearch) || !rawTrimmedQuery) {
      lastCompletedQueryRef.current = '';
      setIsSearching(false);
      setSearchMatches([]);
      setActiveMatchIdx(0);
      setSearchHasUnocrdScannedPage(false);
      return;
    }

    if (lastCompletedQueryRef.current !== rawTrimmedQuery) {
      setSearchMatches([]);
      setActiveMatchIdx(0);
    }
    setIsSearching(true);

    let cancelled = false;
    const q = rawTrimmedQuery.toLowerCase();
    const qNorm = q.replace(/\s+/g, ' ').trim();

    function findOcrMatchesForPage(p: number, pageOcr: OcrResultBlock[]): SearchMatch[] {
      const ocrHits: SearchMatch[] = [];
      if (qNorm.length === 0 || pageOcr.length === 0) return ocrHits;

      // 1. Per-block matches (captures every occurrence inside a multi-word block)
      pageOcr.forEach((b, idx) => {
        const normText = b.text.replace(/\s+/g, ' ').trim();
        if (!normText) return;
        const lowerText = normText.toLowerCase();
        const len = Math.max(1, normText.length);
        let pos = 0;
        let occ = 0;
        while (pos <= lowerText.length - qNorm.length) {
          const hitIdx = lowerText.indexOf(qNorm, pos);
          if (hitIdx === -1) break;
          const startFrac = hitIdx / len;
          const spanFrac = Math.max(0.015, qNorm.length / len);
          const hitX = Math.max(0, Math.min(0.995, b.x + startFrac * b.width));
          const hitW = Math.min(1 - hitX, Math.max(0.008, spanFrac * b.width));
          ocrHits.push({
            id: `match-ocr-${p}-${idx}-${occ}-${b.id}`,
            pageNumber: p,
            text: normText.slice(hitIdx, hitIdx + qNorm.length),
            source: 'ocr',
            x: hitX,
            y: b.y,
            width: hitW,
            height: b.height,
          });
          occ++;
          pos = hitIdx + Math.max(1, qNorm.length);
        }
      });

      // 2. Multi-block same-line phrase matches (in case query spans adjacent OCR blocks)
      if (qNorm.includes(' ') || pageOcr.length > 1) {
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

        lines.forEach((line, lineIdx) => {
          if (line.items.length < 2) return;
          line.items.sort((a, b) => a.x - b.x);
          const chunks: Array<{
            b: (typeof pageOcr)[number];
            normText: string;
            start: number;
            end: number;
          }> = [];
          let joined = '';
          for (const b of line.items) {
            const normText = b.text.replace(/\s+/g, ' ').trim();
            if (!normText) continue;
            if (joined.length > 0) joined += ' ';
            const start = joined.length;
            joined += normText;
            chunks.push({ b, normText, start, end: joined.length });
          }
          const joinedLower = joined.toLowerCase();
          let pos = 0;
          let spanOcc = 0;
          while (pos <= joinedLower.length - qNorm.length) {
            const mStart = joinedLower.indexOf(qNorm, pos);
            if (mStart === -1) break;
            const mEnd = mStart + qNorm.length;
            const covered = chunks.filter((c) => c.end > mStart && c.start < mEnd);
            if (covered.length >= 2) {
              const first = covered[0];
              const last = covered[covered.length - 1];
              const firstOffset = Math.max(0, mStart - first.start);
              const lastOffset = Math.min(last.normText.length, mEnd - last.start);
              const x0 =
                first.b.x +
                (firstOffset / Math.max(1, first.normText.length)) * first.b.width;
              const x1 =
                last.b.x +
                (lastOffset / Math.max(1, last.normText.length)) * last.b.width;
              const y0 = Math.min(...covered.map((c) => c.b.y));
              const y1 = Math.max(...covered.map((c) => c.b.y + c.b.height));
              ocrHits.push({
                id: `match-ocr-span-${p}-${lineIdx}-${spanOcc}`,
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
            pos = mStart + Math.max(1, qNorm.length);
          }
        });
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
            query: rawTrimmedQuery,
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
            lastCompletedQueryRef.current = rawTrimmedQuery;
            setIsSearching(false);
            setSearchHasUnocrdScannedPage(foundUnocrdScanned);
            setSearchMatches(hits);
            if (hits.length > 0) {
              const curPage = currentPageRef.current;
              const firstFromCurrent = hits.findIndex((m) => m.pageNumber >= curPage);
              const startIdx = firstFromCurrent >= 0 ? firstFromCurrent : 0;
              setActiveMatchIdx(startIdx);
              scrollToSearchMatch(hits[startIdx]);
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

      if (!pdfDoc) {
        if (!cancelled) {
          lastCompletedQueryRef.current = rawTrimmedQuery;
          setIsSearching(false);
          setSearchHasUnocrdScannedPage(false);
          setSearchMatches([]);
          setActiveMatchIdx(0);
        }
        return;
      }

      for (let p = 1; p <= pdfDoc.numPages; p++) {
        if (cancelled) return;
        let pageData = getPageUniversalData(docTabKey, pdfDocRevision, p);
        if (!pageData) {
          const page = await pdfDoc.getPage(p);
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
          if (it.strLower.includes(q)) {
            const h = Math.max(9, it.fontSizePt);
            const xNorm = Math.max(0, Math.min(1, it.x / pageW));
            const yNorm = Math.max(0, Math.min(1, (it.y - h) / pageH));
            const itemW = it.rawWidth > 0 ? it.rawWidth : it.width;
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
        lastCompletedQueryRef.current = rawTrimmedQuery;
        setIsSearching(false);
        setSearchHasUnocrdScannedPage(foundUnocrdScanned);
        setSearchMatches(hits);
        if (hits.length > 0) {
          const curPage = currentPageRef.current;
          const firstFromCurrent = hits.findIndex((m) => m.pageNumber >= curPage);
          const startIdx = firstFromCurrent >= 0 ? firstFromCurrent : 0;
          setActiveMatchIdx(startIdx);
          scrollToSearchMatch(hits[startIdx]);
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
