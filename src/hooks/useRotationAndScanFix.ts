import React, { useCallback, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { degrees, PDFDocument } from 'pdf-lib';
import type {
  DeskewBatchSummary,
  DeskewJobState,
  DeskewRunDiagnostics,
  ImportedPageGroup,
  MeasureSettings,
  OcrJobState,
  OcrPageState,
  OcrResultBlock,
  OcrRunDiagnostics,
  OcrSpeedMode,
  PageDimension,
  PageQueue,
  PdfAnnotation,
  PdfDocumentTab,
  ScanColorMode,
  SearchMatch,
  StraightenInspectionItem,
  StraightenInspectionState,
  StructuralCacheOp,
  StructuralUndoPayload,
  VectorLineSnapTarget,
} from '../types/pdf';
import { getOcrGeometryEngine } from '../utils/ocrEngine';
import {
  SKEW_DEADBAND_DEG,
  buildSkewNotice,
  estimateSkewFromOcrBlocks,
  restorePdfPagesFromSnapshot,
  straightenPdfPage,
  transformAnnotationsForArbitraryRotation,
} from '../utils/scanDeskew';
import { createPdfJsLoadingTask } from '../utils/pdfJsConfig';
import { invalidateDocSnapTargets } from '../utils/snapTargetQueue';
import { pageRenderCache } from '../utils/pageRenderCache';
import { ensurePdfJsDoc, releaseLazyPdfJsDocForTab } from '../utils/pdfJsLazyLoader';
import { extractTabStateForStorage } from '../utils/workspacePersistence';
import {
  parsePageRange,
  rotateAnnotationsForPages,
  rotatePdfPages,
} from '../utils/pdfOperations';
import { clearBlueprintSheetMetaCache } from '../utils/blueprintSheetIndex';
import { clearPageDataHubRevision } from '../utils/pageDataHub';
import {
  cloneImportedPageGroupsSnapshot,
  clonePageQueuesSnapshot,
  readFreshPageDimensionsFromDoc,
  savePersistedTabBinary,
  savePersistedTabState,
} from '../utils/appHelpers';

export interface UseRotationAndScanFixParams {
  activeDocTabId: string | null;
  activeDocTabIdRef: React.MutableRefObject<string | null>;
  docTabsRef: React.MutableRefObject<PdfDocumentTab[]>;
  setDocTabs: React.Dispatch<React.SetStateAction<PdfDocumentTab[]>>;
  pdfDoc: PDFDocumentProxy | null;
  setPdfDoc: React.Dispatch<React.SetStateAction<PDFDocumentProxy | null>>;
  pdfDocForBytesRef: React.MutableRefObject<Uint8Array | null>;
  setPdfDocRevision: React.Dispatch<React.SetStateAction<number>>;
  pdfBytes: Uint8Array | null;
  setPdfBytes: React.Dispatch<React.SetStateAction<Uint8Array | null>>;
  pdfBytesRef: React.MutableRefObject<Uint8Array | null>;
  originalRawPdfBytes: Uint8Array | null;
  originalRawPdfBytesRef: React.MutableRefObject<Uint8Array | null>;
  numPages: number;
  currentPage: number;
  currentPageRef: React.MutableRefObject<number>;
  measureSettings: MeasureSettings;
  annotations: PdfAnnotation[];
  setAnnotations: React.Dispatch<React.SetStateAction<PdfAnnotation[]>>;
  annotationsRef: React.MutableRefObject<PdfAnnotation[]>;
  pageQueuesRef: React.MutableRefObject<PageQueue[]>;
  activePageQueueIdRef: React.MutableRefObject<string | null>;
  pageDimensions: Record<number, PageDimension>;
  setPageDimensions: React.Dispatch<React.SetStateAction<Record<number, PageDimension>>>;
  pageDimensionsRef: React.MutableRefObject<Record<number, PageDimension>>;
  importedPageGroupsRef: React.MutableRefObject<ImportedPageGroup[]>;
  ocrBlocks: OcrResultBlock[];
  setOcrBlocks: React.Dispatch<React.SetStateAction<OcrResultBlock[]>>;
  ocrBlocksRef: React.MutableRefObject<OcrResultBlock[]>;
  ocrPageMeta: Record<number, OcrPageState>;
  setOcrPageMeta: React.Dispatch<React.SetStateAction<Record<number, OcrPageState>>>;
  ocrPageMetaRef: React.MutableRefObject<Record<number, OcrPageState>>;
  ocrJobsByTab: Record<string, OcrJobState>;
  ocrSpaceGapMultiplierRef: React.MutableRefObject<number>;
  setOcrDiagnosticsByTab: React.Dispatch<
    React.SetStateAction<Record<string, Record<number, OcrRunDiagnostics>>>
  >;
  setPrevOcrDiagnosticsByTab: React.Dispatch<
    React.SetStateAction<Record<string, Record<number, OcrRunDiagnostics>>>
  >;
  detectedLinesByPage: Record<number, VectorLineSnapTarget[]>;
  setDetectedLinesByPage: React.Dispatch<
    React.SetStateAction<Record<number, VectorLineSnapTarget[]>>
  >;
  detectedLinesByPageRef: React.MutableRefObject<Record<number, VectorLineSnapTarget[]>>;
  setSearchMatches: React.Dispatch<React.SetStateAction<SearchMatch[]>>;
  setIsBusy: React.Dispatch<React.SetStateAction<boolean>>;
  setRotateModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setFixScanModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  straightenInspectionByTab: Record<string, StraightenInspectionState | null>;
  setStraightenInspectionByTab: React.Dispatch<
    React.SetStateAction<Record<string, StraightenInspectionState | null>>
  >;
  deskewJobsByTab: Record<string, DeskewJobState>;
  setDeskewJobsByTab: React.Dispatch<React.SetStateAction<Record<string, DeskewJobState>>>;
  pageTransformHistoryByTabRef: React.MutableRefObject<
    Record<
      string,
      Record<
        number,
        { coarseDeg: number; manualDeg: number; isDeskewed: boolean; isColorCleaned: boolean }
      >
    >
  >;
  setPageTransformRevision: React.Dispatch<React.SetStateAction<number>>;
  handleUndoRef: React.MutableRefObject<() => void>;
  jumpToPage: (
    pageNum: number,
    options?: {
      skipHistory?: boolean;
      historyLabel?: string;
      totalPagesOverride?: number;
    }
  ) => void;
  showToast: (msg: string, action?: { label: string; onClick: () => void } | null) => void;
  cancelOcrJobForTab: (tabId: string | null) => void;
  handleDetectedRasterLines: (pageNumber: number, lines: VectorLineSnapTarget[]) => void;
  startBackgroundOcrJob: (
    targetTabId: string,
    targetPages: number[],
    speedMode: OcrSpeedMode,
    explicitSourceBytes?: Uint8Array
  ) => Promise<void>;
  awaitTabSanitizationIfPending: (
    tabId: string | null,
    actionLabel: string
  ) => Promise<Uint8Array | null>;
  pushStructuralUndoPoint: (params: {
    tabId: string;
    label: string;
    preBytes: Uint8Array;
    cacheOp: StructuralCacheOp;
    preAnnotations: PdfAnnotation[];
    prePageQueues: PageQueue[];
    preActiveQueueId: string | null;
    focusPage: number;
    prePageDimensions?: Record<number, PageDimension>;
    preImportedPageGroups?: ImportedPageGroup[];
    preOcrBlocks?: OcrResultBlock[];
    preOcrPageMeta?: Record<number, OcrPageState>;
    preDetectedLinesByPage?: Record<number, VectorLineSnapTarget[]>;
  }) => Promise<StructuralUndoPayload | null>;
  rollbackStructuralUndoPoint: (tabId: string | null, blobKey: string | null) => void;
}

export function useRotationAndScanFix({
  activeDocTabId,
  activeDocTabIdRef,
  docTabsRef,
  setDocTabs,
  pdfDoc,
  setPdfDoc,
  pdfDocForBytesRef,
  setPdfDocRevision,
  pdfBytes,
  setPdfBytes,
  pdfBytesRef,
  originalRawPdfBytes,
  originalRawPdfBytesRef,
  numPages,
  currentPage,
  currentPageRef,
  measureSettings,
  annotations,
  setAnnotations,
  annotationsRef,
  pageQueuesRef,
  activePageQueueIdRef,
  pageDimensions,
  setPageDimensions,
  pageDimensionsRef,
  importedPageGroupsRef,
  ocrBlocks,
  setOcrBlocks,
  ocrBlocksRef,
  ocrPageMeta,
  setOcrPageMeta,
  ocrPageMetaRef,
  ocrJobsByTab,
  ocrSpaceGapMultiplierRef,
  setOcrDiagnosticsByTab,
  setPrevOcrDiagnosticsByTab,
  detectedLinesByPage,
  setDetectedLinesByPage,
  detectedLinesByPageRef,
  setSearchMatches,
  setIsBusy,
  setRotateModalOpen,
  setFixScanModalOpen,
  straightenInspectionByTab,
  setStraightenInspectionByTab,
  deskewJobsByTab,
  setDeskewJobsByTab,
  pageTransformHistoryByTabRef,
  setPageTransformRevision,
  handleUndoRef,
  jumpToPage,
  showToast,
  cancelOcrJobForTab,
  handleDetectedRasterLines,
  startBackgroundOcrJob,
  awaitTabSanitizationIfPending,
  pushStructuralUndoPoint,
  rollbackStructuralUndoPoint,
}: UseRotationAndScanFixParams) {
  const [deskewDiagnosticsByTab, setDeskewDiagnosticsByTab] = useState<
    Record<string, Record<number, DeskewRunDiagnostics>>
  >({});
  const [deskewBatchSummaryByTab, setDeskewBatchSummaryByTab] = useState<
    Record<string, DeskewBatchSummary>
  >({});
  const [isRevertingStraighten, setIsRevertingStraighten] = useState<boolean>(false);
  const [rotationActivityStatus, setRotationActivityStatus] = useState<string | null>(null);
  const deskewJobAbortRefs = useRef<Record<string, AbortController>>({});
  const deskewKeepAllWhenDoneByTabRef = useRef<Record<string, boolean>>({});
  const deskewRevertedPagesByTabRef = useRef<Record<string, Set<number>>>({});
  const deskewKeptPagesByTabRef = useRef<Record<string, Set<number>>>({});
  const deskewPdfLockRef = useRef<Record<string, Promise<void>>>({});

  const cancelDeskewJobForTab = useCallback(
    (tabId: string | null | undefined) => {
      if (!tabId) return;
      const ctrl = deskewJobAbortRefs.current[tabId];
      if (ctrl) {
        ctrl.abort();
      }
      deskewKeepAllWhenDoneByTabRef.current[tabId] = false;
      setDeskewJobsByTab((prev) => {
        const existing = prev[tabId];
        if (!existing) return prev;
        getOcrGeometryEngine().cancelJob(existing.jobId);
        return {
          ...prev,
          [tabId]: { ...existing, status: 'cancelling', keepAllWhenDone: false },
        };
      });
    },
    [setDeskewJobsByTab]
  );

  // Shared page rotation handler (used by ribbon quick rotate, modal rotate, and page-group rotate)
  const rotatePagesInternal = async (
    targetPagesRaw: number[],
    delta: number,
    toastLabel?: string
  ): Promise<boolean> => {
    if (!pdfBytes) return false;
    const targetPages = Array.from(new Set(targetPagesRaw))
      .filter((p) => p >= 1 && p <= Math.max(1, numPages))
      .sort((a, b) => a - b);
    if (targetPages.length === 0) return false;

    cancelOcrJobForTab(activeDocTabId);
    if (activeDocTabId) getOcrGeometryEngine().clearDocCache(activeDocTabId);
    const targetSet = new Set(targetPages);
    setIsBusy(true);
    setRotationActivityStatus(
      targetPages.length === 1 ? 'Rotating page...' : `Rotating ${targetPages.length} pages...`
    );
    let pushedUndo: StructuralUndoPayload | null = null;
    try {
      const freshBytes = await awaitTabSanitizationIfPending(activeDocTabId, 'rotating pages');
      if (!freshBytes) return false;
      if (activeDocTabId) {
        pushedUndo = await pushStructuralUndoPoint({
          tabId: activeDocTabId,
          label: targetPages.length === 1 ? 'Rotate Page' : `Rotate ${targetPages.length} Pages`,
          preBytes: freshBytes,
          cacheOp: { kind: 'rotate', pages: [...targetPages] },
          preAnnotations: annotationsRef.current,
          prePageQueues: pageQueuesRef.current,
          preActiveQueueId: activePageQueueIdRef.current,
          focusPage: targetPages[0] ?? currentPageRef.current,
          prePageDimensions: pageDimensionsRef.current,
          preImportedPageGroups: importedPageGroupsRef.current,
          preOcrBlocks: ocrBlocksRef.current,
          preOcrPageMeta: ocrPageMetaRef.current,
          preDetectedLinesByPage: detectedLinesByPageRef.current,
        });
      }
      // Yield one animation frame so the BackgroundActivityPill paints before pdf-lib runs
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
      const next = await rotatePdfPages(freshBytes, targetPages, delta);
      const nextAnnots = rotateAnnotationsForPages(annotationsRef.current, targetPages, delta, {
        recalculateMeasureText: measureSettings.recalculateOnRotate,
        defaultMeasureSettings: measureSettings,
        pageDimensions: pageDimensionsRef.current,
      });
      const normDelta = (((Math.round(delta / 90) * 90) % 360) + 360) % 360;
      const swapsAxes = Math.abs(delta % 180) === 90 || normDelta === 90 || normDelta === 270;
      const immediateDims: Record<number, PageDimension> = { ...pageDimensionsRef.current };
      targetPages.forEach((p) => {
        const existing = immediateDims[p];
        if (!existing) return;
        immediateDims[p] = {
          ...existing,
          width: swapsAxes ? existing.height : existing.width,
          height: swapsAxes ? existing.width : existing.height,
          rotation: (((existing.rotation + normDelta) % 360) + 360) % 360,
        };
      });
      pageDimensionsRef.current = immediateDims;
      setPageDimensions(immediateDims);
      setAnnotations(nextAnnots);
      setOcrBlocks((prev) => prev.filter((b) => !targetSet.has(b.pageNumber)));
      setOcrPageMeta((prev) => {
        const copy = { ...prev };
        targetPages.forEach((p) => delete copy[p]);
        return copy;
      });
      setDetectedLinesByPage((prev) => {
        const copy = { ...prev };
        targetPages.forEach((p) => delete copy[p]);
        return copy;
      });
      setSearchMatches([]);
      let reloadedDoc: PDFDocumentProxy | null = null;
      let nextRev: number | null = null;
      let freshDims: Record<number, PageDimension> = {};
      if (activeDocTabId) {
        const skipEagerPdfJs = pageRenderCache.isPdfiumAvailable();
        if (skipEagerPdfJs) {
          releaseLazyPdfJsDocForTab(activeDocTabId, { destroyInCache: true });
        } else {
          reloadedDoc = await pageRenderCache.getOrLoadTabPdfDoc(activeDocTabId, next);
        }
        await pageRenderCache.applyStructuralCacheTransform(
          activeDocTabId,
          { kind: 'rotate', pages: targetPages },
          'forward'
        );
        nextRev = pageRenderCache.getTabRevision(activeDocTabId);
        clearBlueprintSheetMetaCache(activeDocTabId);
        clearPageDataHubRevision(activeDocTabId, nextRev);
        invalidateDocSnapTargets(activeDocTabId);
        if (skipEagerPdfJs) {
          await pageRenderCache.registerPdfiumDocument({
            docKey: activeDocTabId,
            revision: nextRev,
            filePath: null,
            bytes: next,
            useDiskPath: false,
          });
        }
        freshDims = await readFreshPageDimensionsFromDoc(reloadedDoc, targetPages, next);
      }
      const mergedDims: Record<number, PageDimension> = {
        ...immediateDims,
        ...freshDims,
      };
      pageDimensionsRef.current = mergedDims;
      setPageDimensions(mergedDims);
      if (nextRev !== null) {
        pdfDocForBytesRef.current = next;
        pdfBytesRef.current = next;
        setPdfDoc(reloadedDoc);
        setPdfDocRevision(nextRev);
      }
      setPdfBytes(next);
      if (activeDocTabId) {
        setDocTabs((prevTabs) =>
          prevTabs.map((t) => {
            if (t.id !== activeDocTabId) return t;
            const nextOcrMeta = { ...t.ocrPageMeta };
            const nextDetectedLines = { ...t.detectedLinesByPage };
            targetPages.forEach((p) => {
              delete nextOcrMeta[p];
              delete nextDetectedLines[p];
            });
            return {
              ...t,
              pdfBytes: next,
              ...(reloadedDoc ? { pdfDoc: reloadedDoc } : {}),
              ...(nextRev !== null ? { pdfDocRevision: nextRev } : {}),
              annotations: nextAnnots,
              pageDimensions: { ...t.pageDimensions, ...mergedDims },
              ocrBlocks: t.ocrBlocks.filter((b) => !targetSet.has(b.pageNumber)),
              ocrPageMeta: nextOcrMeta,
              detectedLinesByPage: nextDetectedLines,
              searchMatches: [],
            };
          })
        );
      }
      if (activeDocTabId) {
        const tabHist = (pageTransformHistoryByTabRef.current[activeDocTabId] ??= {});
        const normManual = (((Math.round(delta / 90) * 90) % 360) + 360) % 360;
        targetPages.forEach((p) => {
          const prevHist = tabHist[p] || {
            coarseDeg: 0,
            manualDeg: 0,
            isDeskewed: false,
            isColorCleaned: false,
          };
          tabHist[p] = {
            ...prevHist,
            manualDeg: (((prevHist.manualDeg + normManual) % 360) + 360) % 360,
          };
        });
        setPageTransformRevision((n) => n + 1);
        setStraightenInspectionByTab((prev) => ({ ...prev, [activeDocTabId]: null }));
        void savePersistedTabBinary(
          activeDocTabId,
          originalRawPdfBytesRef.current || next,
          next
        );
      }
      if (toastLabel) {
        showToast(toastLabel);
      } else if (targetPages.length === 1) {
        showToast(`Rotated Page ${targetPages[0]} by ${delta > 0 ? `+${delta}` : delta}°`);
      } else {
        showToast(`Rotated ${targetPages.length} page(s) by ${delta > 0 ? `+${delta}` : delta}°`);
      }
      return true;
    } catch (err) {
      rollbackStructuralUndoPoint(activeDocTabId, pushedUndo?.blobKey ?? null);
      console.error('Rotate pages failed:', err);
      showToast('Could not rotate selected page(s).');
      return false;
    } finally {
      setRotationActivityStatus(null);
      setIsBusy(false);
    }
  };

  // Rotate current page AND transform all overlays/annotations on that page
  const handleRotateCurrent = async (delta: number) => {
    await rotatePagesInternal([currentPage], delta);
  };

  const runWithDeskewPdfLock = useCallback(
    async <T,>(tabId: string, fn: () => Promise<T>): Promise<T> => {
      const prev = deskewPdfLockRef.current[tabId] || Promise.resolve();
      let release!: () => void;
      const gate = new Promise<void>((res) => {
        release = res;
      });
      deskewPdfLockRef.current[tabId] = prev.then(() => gate, () => gate);
      await prev;
      try {
        return await fn();
      } finally {
        release();
      }
    },
    []
  );

  // Revert any auto-applied rotation (scanned coarse auto-rotate or digital text-angle auto-rotate)
  const handleRevertAutoRotate = async () => {
    const targetTabId = activeDocTabIdRef.current;
    const preBytes = pdfBytesRef.current;
    if (!targetTabId || !preBytes) return;
    const tabHist = pageTransformHistoryByTabRef.current[targetTabId] || {};
    const revertEntries = Object.entries(tabHist)
      .map(([pStr, entry]) => {
        const normCoarse = (((entry.coarseDeg || 0) % 360) + 360) % 360;
        return {
          pageNumber: Number(pStr),
          revDelta: normCoarse === 0 ? 0 : (360 - normCoarse) % 360,
        };
      })
      .filter((e) => Number.isInteger(e.pageNumber) && e.pageNumber >= 1 && e.revDelta !== 0)
      .sort((a, b) => a.pageNumber - b.pageNumber);
    if (revertEntries.length === 0) return;

    const targetPages = revertEntries.map((e) => e.pageNumber);
    const targetSet = new Set(targetPages);
    cancelOcrJobForTab(targetTabId);
    getOcrGeometryEngine().clearDocCache(targetTabId);
    setIsBusy(true);
    let pushedUndo: StructuralUndoPayload | null = null;
    try {
      const freshBytes = await awaitTabSanitizationIfPending(
        targetTabId,
        'reverting auto-rotation'
      );
      if (!freshBytes) return;
      pushedUndo = await pushStructuralUndoPoint({
        tabId: targetTabId,
        label: 'Revert Auto-Rotate',
        preBytes: freshBytes,
        cacheOp: { kind: 'rotate', pages: [...targetPages] },
        preAnnotations: annotationsRef.current,
        prePageQueues: pageQueuesRef.current,
        preActiveQueueId: activePageQueueIdRef.current,
        focusPage: targetPages[0] ?? currentPageRef.current,
        prePageDimensions: pageDimensionsRef.current,
        preImportedPageGroups: importedPageGroupsRef.current,
        preOcrBlocks: ocrBlocksRef.current,
        preOcrPageMeta: ocrPageMetaRef.current,
        preDetectedLinesByPage: detectedLinesByPageRef.current,
      });

      const pagesByRevDelta: Record<number, number[]> = {};
      for (const { pageNumber, revDelta } of revertEntries) {
        (pagesByRevDelta[revDelta] ??= []).push(pageNumber);
      }

      let nextBytes = freshBytes;
      await runWithDeskewPdfLock(targetTabId, async () => {
        for (const [deltaStr, pages] of Object.entries(pagesByRevDelta)) {
          const delta = Number(deltaStr);
          if (delta !== 0 && pages.length > 0) {
            nextBytes = await rotatePdfPages(nextBytes, pages, delta);
          }
        }
        const liveHist = (pageTransformHistoryByTabRef.current[targetTabId] ??= {});
        for (const p of targetPages) {
          const prevHist = liveHist[p] || {
            coarseDeg: 0,
            manualDeg: 0,
            isDeskewed: false,
            isColorCleaned: false,
          };
          liveHist[p] = { ...prevHist, coarseDeg: 0 };
        }
      });

      let nextAnnots = annotationsRef.current;
      for (const [deltaStr, pages] of Object.entries(pagesByRevDelta)) {
        const delta = Number(deltaStr);
        if (delta !== 0 && pages.length > 0) {
          nextAnnots = rotateAnnotationsForPages(nextAnnots, pages, delta, {
            recalculateMeasureText: measureSettings.recalculateOnRotate,
            defaultMeasureSettings: measureSettings,
            pageDimensions: pageDimensionsRef.current,
          });
        }
      }
      const immediateDims: Record<number, PageDimension> = { ...pageDimensionsRef.current };
      for (const { pageNumber, revDelta } of revertEntries) {
        const existing = immediateDims[pageNumber];
        if (!existing) continue;
        const swapsAxes = Math.abs(revDelta % 180) === 90 || revDelta === 90 || revDelta === 270;
        immediateDims[pageNumber] = {
          ...existing,
          width: swapsAxes ? existing.height : existing.width,
          height: swapsAxes ? existing.width : existing.height,
          rotation: (((existing.rotation + revDelta) % 360) + 360) % 360,
        };
      }
      pageDimensionsRef.current = immediateDims;
      setPageDimensions(immediateDims);
      setAnnotations(nextAnnots);
      setOcrBlocks((prev) => prev.filter((b) => !targetSet.has(b.pageNumber)));
      setOcrPageMeta((prev) => {
        const copy = { ...prev };
        targetPages.forEach((p) => delete copy[p]);
        return copy;
      });
      setDetectedLinesByPage((prev) => {
        const copy = { ...prev };
        targetPages.forEach((p) => delete copy[p]);
        return copy;
      });
      setSearchMatches([]);

      const skipEagerPdfJs = pageRenderCache.isPdfiumAvailable();
      if (skipEagerPdfJs) {
        releaseLazyPdfJsDocForTab(targetTabId, { destroyInCache: true });
      }
      const reloadedDoc = skipEagerPdfJs
        ? null
        : await pageRenderCache.getOrLoadTabPdfDoc(targetTabId, nextBytes);
      await pageRenderCache.applyStructuralCacheTransform(
        targetTabId,
        { kind: 'rotate', pages: targetPages },
        'forward'
      );
      const nextRev = pageRenderCache.getTabRevision(targetTabId);
      clearBlueprintSheetMetaCache(targetTabId);
      clearPageDataHubRevision(targetTabId, nextRev);
      invalidateDocSnapTargets(targetTabId);
      if (skipEagerPdfJs) {
        await pageRenderCache.registerPdfiumDocument({
          docKey: targetTabId,
          revision: nextRev,
          filePath: null,
          bytes: nextBytes,
          useDiskPath: false,
        });
      }
      const freshDims = await readFreshPageDimensionsFromDoc(reloadedDoc, targetPages, nextBytes);

      const mergedDims: Record<number, PageDimension> = {
        ...immediateDims,
        ...freshDims,
      };
      pageDimensionsRef.current = mergedDims;
      setPageDimensions(mergedDims);

      pdfDocForBytesRef.current = nextBytes;
      pdfBytesRef.current = nextBytes;
      setPdfDoc(reloadedDoc);
      setPdfDocRevision(nextRev);
      setPdfBytes(nextBytes);

      setDocTabs((prevTabs) =>
        prevTabs.map((t) => {
          if (t.id !== targetTabId) return t;
          const nextOcrMeta = { ...t.ocrPageMeta };
          const nextDetectedLines = { ...t.detectedLinesByPage };
          targetPages.forEach((p) => {
            delete nextOcrMeta[p];
            delete nextDetectedLines[p];
          });
          return {
            ...t,
            pdfBytes: nextBytes,
            pdfDoc: reloadedDoc,
            pdfDocRevision: nextRev,
            annotations: nextAnnots,
            pageDimensions: { ...t.pageDimensions, ...mergedDims },
            ocrBlocks: t.ocrBlocks.filter((b) => !targetSet.has(b.pageNumber)),
            ocrPageMeta: nextOcrMeta,
            detectedLinesByPage: nextDetectedLines,
            searchMatches: [],
          };
        })
      );

      setDeskewDiagnosticsByTab((prev) => {
        const existingTab = prev[targetTabId];
        if (!existingTab) return prev;
        const nextTab = { ...existingTab };
        for (const p of targetPages) {
          const d = nextTab[p];
          if (!d) continue;
          nextTab[p] = {
            ...d,
            coarseRotationAppliedDeg: 0,
            timestamp: Date.now(),
          };
        }
        return { ...prev, [targetTabId]: nextTab };
      });
      setStraightenInspectionByTab((prev) => ({ ...prev, [targetTabId]: null }));
      setPageTransformRevision((n) => n + 1);
      void savePersistedTabBinary(
        targetTabId,
        originalRawPdfBytesRef.current || nextBytes,
        nextBytes
      );

      if (targetPages.length === 1) {
        showToast(`Reverted auto-rotation on Page ${targetPages[0]}`);
      } else {
        showToast(`Reverted auto-rotation on ${targetPages.length} pages`);
      }
    } catch (err) {
      rollbackStructuralUndoPoint(targetTabId, pushedUndo?.blobKey ?? null);
      console.error('Revert auto-rotate failed:', err);
      showToast('Could not revert auto-rotation.');
    } finally {
      setIsBusy(false);
    }
  };

  // Auto-Rotate & Scan Straightening (lines first -> fast DBNet text-geometry fallback + pre/post verification loop)
  const estimateAndStraightenPages = async (
    targetPages: number[],
    options: {
      detectCoarseFirst?: boolean;
      skipFineDeskew?: boolean;
      colorMode?: ScanColorMode;
      explicitContext?: {
        tabId: string;
        initialBytes: Uint8Array;
        initialOriginalRawBytes: Uint8Array | null;
        initialAnnotations: PdfAnnotation[];
        initialPageDimensions: Record<number, PageDimension>;
        initialOcrBlocks: OcrResultBlock[];
        initialOcrPageMeta: Record<number, OcrPageState>;
        initialDetectedLines: Record<number, VectorLineSnapTarget[]>;
      };
    }
  ): Promise<{
    tabId: string;
    workingBytes: Uint8Array;
    evaluatedCount: number;
    straightenedCount: number;
    coarseRotatedCount: number;
    colorCleanedCount: number;
    cancelled: boolean;
  } | null> => {
    const effectiveColorMode: ScanColorMode = options.colorMode ?? 'auto-clean';
    const tabId = options.explicitContext?.tabId ?? activeDocTabId;
    const initialBytes = options.explicitContext?.initialBytes ?? pdfBytes;
    if (!initialBytes || !tabId || targetPages.length === 0) return null;
    if (deskewJobAbortRefs.current[tabId] || deskewJobsByTab[tabId]) {
      showToast('Deskew is already running for this document.');
      return null;
    }

    const sortedPages = Array.from(new Set(targetPages)).sort((a, b) => a - b);
    cancelOcrJobForTab(tabId);
    const engine = getOcrGeometryEngine();
    engine.clearDocCache(tabId);

    const jobId = `deskew-${tabId}-${Date.now()}`;
    const abortCtrl = new AbortController();
    deskewJobAbortRefs.current[tabId] = abortCtrl;
    deskewKeepAllWhenDoneByTabRef.current[tabId] = false;
    deskewRevertedPagesByTabRef.current[tabId] = new Set<number>();
    deskewKeptPagesByTabRef.current[tabId] = new Set<number>();

    const tBatchStart = performance.now();
    const round4 = (n: number) => Number(n.toFixed(4));
    const batchPreBytes = initialBytes;
    const batchPreAnnots = options.explicitContext
      ? options.explicitContext.initialAnnotations
      : annotations;
    const batchPreDimensions = options.explicitContext
      ? { ...options.explicitContext.initialPageDimensions }
      : { ...pageDimensions };
    const batchPreOcrBlocks = options.explicitContext
      ? [...options.explicitContext.initialOcrBlocks]
      : [...ocrBlocks];
    const batchPreOcrMeta = options.explicitContext
      ? { ...options.explicitContext.initialOcrPageMeta }
      : { ...ocrPageMeta };
    const batchPreDetectedLines = options.explicitContext
      ? { ...options.explicitContext.initialDetectedLines }
      : { ...detectedLinesByPage };
    const baseRawBytes =
      (options.explicitContext
        ? options.explicitContext.initialOriginalRawBytes
        : originalRawPdfBytes) || batchPreBytes;
    const tabForSnapshot = docTabsRef.current.find((t) => t.id === tabId);
    const batchPrePageQueues =
      activeDocTabIdRef.current === tabId
        ? clonePageQueuesSnapshot(pageQueuesRef.current)
        : clonePageQueuesSnapshot(tabForSnapshot?.pageQueues || []);
    const batchPreActiveQueueId =
      activeDocTabIdRef.current === tabId
        ? activePageQueueIdRef.current
        : tabForSnapshot?.activePageQueueId ?? null;
    const batchPreImportedGroups =
      activeDocTabIdRef.current === tabId
        ? cloneImportedPageGroupsSnapshot(importedPageGroupsRef.current)
        : cloneImportedPageGroupsSnapshot(tabForSnapshot?.importedPageGroups || []);
    let deskewUndoEntry: StructuralUndoPayload | null = null;
    const deskewMutatedPages = new Set<number>();
    const ensureDeskewUndoPoint = async (mutatedPageNum: number) => {
      deskewMutatedPages.add(mutatedPageNum);
      const sortedMutated = Array.from(deskewMutatedPages).sort((a, b) => a - b);
      if (!deskewUndoEntry) {
        deskewUndoEntry = await pushStructuralUndoPoint({
          tabId,
          label: options.detectCoarseFirst ? 'Fix Scan / Deskew' : 'Deskew Pages',
          preBytes: batchPreBytes,
          cacheOp: { kind: 'deskew', pages: sortedMutated },
          preAnnotations: batchPreAnnots,
          prePageQueues: batchPrePageQueues,
          preActiveQueueId: batchPreActiveQueueId,
          focusPage: mutatedPageNum,
          prePageDimensions: batchPreDimensions,
          preImportedPageGroups: batchPreImportedGroups,
          preOcrBlocks: batchPreOcrBlocks,
          preOcrPageMeta: batchPreOcrMeta,
          preDetectedLinesByPage: batchPreDetectedLines,
        });
      } else if (deskewUndoEntry.cacheOp.kind === 'deskew') {
        deskewUndoEntry.cacheOp.pages = sortedMutated;
      }
    };

    let workingBytes = batchPreBytes;
    let workingAnnotations = batchPreAnnots;
    let workingDimensions = { ...batchPreDimensions };
    let workingOcrBlocks = [...batchPreOcrBlocks];
    let workingOcrMeta = { ...batchPreOcrMeta };
    let workingDetectedLines = { ...batchPreDetectedLines };
    let coarseRotatedCount = 0;
    let liveStraightenedCount = 0;
    let colorCleanedCount = 0;
    let colorCleanedOnlyCount = 0;
    let evaluatedCount = 0;
    let skippedDeadbandCount = 0;
    let autoRotatedOnlyCount = 0;
    let sumPageMs = 0;
    const noticesByPage: Record<number, string> = {};

    setDeskewJobsByTab((prev) => ({
      ...prev,
      [tabId]: {
        jobId,
        tabId,
        mode: options.detectCoarseFirst ? 'auto-rotate' : 'straighten',
        pages: sortedPages,
        completedCount: 0,
        totalCount: sortedPages.length,
        activePageNumber: sortedPages[0] ?? null,
        straightenedCount: 0,
        status: 'running',
        keepAllWhenDone: false,
      },
    }));

    setDeskewBatchSummaryByTab((prev) => ({
      ...prev,
      [tabId]: {
        totalPagesTargeted: sortedPages.length,
        totalPagesEvaluated: 0,
        straightenedCount: 0,
        skippedDeadbandCount: 0,
        autoRotatedOnlyCount: 0,
        revertedCount: 0,
        keptCount: 0,
        wallTotalMs: 0,
        sumPageMs: 0,
        cancelled: false,
        keepAllWhenDoneApplied: false,
        startedAt: Date.now(),
        finishedAt: null,
      },
    }));

    // Reset any prior stale inspection state for this tab before starting a fresh run
    setStraightenInspectionByTab((prev) => ({ ...prev, [tabId]: null }));

    let batchInitialTask: ReturnType<typeof createPdfJsLoadingTask> | null = null;
    let batchInitialDoc: PDFDocumentProxy | null = null;
    const ensureInitialPdfDoc = async (): Promise<PDFDocumentProxy> => {
      if (batchInitialDoc) return batchInitialDoc;
      batchInitialTask = createPdfJsLoadingTask(batchPreBytes);
      batchInitialDoc = await batchInitialTask.promise;
      return batchInitialDoc;
    };

    let workingPdfDoc: PDFDocument | null = null;
    let origPdfDoc: PDFDocument | null = null;
    const appliedRevertsInWorkingDoc = new Set<number>();
    let pendingBinaryPersistBytes: Uint8Array | null = null;

    const ensureWorkingPdfDoc = async (): Promise<PDFDocument> => {
      if (!workingPdfDoc) {
        workingPdfDoc = await PDFDocument.load(batchPreBytes, {
          ignoreEncryption: false,
          throwOnInvalidObject: false,
          updateMetadata: false,
        });
      }
      return workingPdfDoc;
    };

    const syncMidBatchRevertsIntoWorkingDoc = async (doc: PDFDocument, excludePage?: number) => {
      const pendingReverts = Array.from(
        deskewRevertedPagesByTabRef.current[tabId] || []
      ).filter((rp) => rp !== excludePage && !appliedRevertsInWorkingDoc.has(rp));
      if (pendingReverts.length === 0) return false;
      if (!origPdfDoc) {
        origPdfDoc = await PDFDocument.load(batchPreBytes, {
          ignoreEncryption: false,
          throwOnInvalidObject: false,
          updateMetadata: false,
        });
      }
      const docCount = doc.getPageCount();
      const origCount = origPdfDoc.getPageCount();
      const validTargets = pendingReverts
        .filter((rp) => rp >= 1 && rp <= docCount && rp <= origCount)
        .sort((a, b) => a - b);
      if (validTargets.length === 0) return false;
      const copiedPages = await doc.copyPages(
        origPdfDoc,
        validTargets.map((rp) => rp - 1)
      );
      validTargets.forEach((rp, idx) => {
        const targetIndex = rp - 1;
        doc.insertPage(targetIndex, copiedPages[idx]);
        doc.removePage(targetIndex + 1);
        appliedRevertsInWorkingDoc.add(rp);
      });
      return true;
    };

    const loadSingleCoarseRotatedPage = async (doc: PDFDocument, pageNum: number) => {
      const onePageDoc = await PDFDocument.create();
      const [copied] = await onePageDoc.copyPages(doc, [pageNum - 1]);
      onePageDoc.addPage(copied);
      const onePageBytes = await onePageDoc.save({ useObjectStreams: false });
      const task = createPdfJsLoadingTask(onePageBytes, undefined, { skipSlice: true });
      const pdfJsDoc = await task.promise;
      const page = await pdfJsDoc.getPage(1);
      return {
        page,
        cleanup: () => {
          try {
            page.cleanup();
          } catch {
            // ignore
          }
          try {
            void task.destroy();
          } catch {
            // ignore
          }
        },
      };
    };

    const loadInitialTransientPage = async (pageNum: number) => {
      const doc = await ensureInitialPdfDoc();
      const page: PDFPageProxy = await doc.getPage(pageNum);
      return {
        page,
        cleanup: () => {
          try {
            page.cleanup();
          } catch {
            // ignore
          }
        },
      };
    };

    try {
      for (let pageIdx = 0; pageIdx < sortedPages.length; pageIdx++) {
        if (abortCtrl.signal.aborted) break;
        const pNum = sortedPages[pageIdx];

        setDeskewJobsByTab((prev) => {
          const cur = prev[tabId];
          if (!cur || cur.jobId !== jobId) return prev;
          return {
            ...prev,
            [tabId]: {
              ...cur,
              activePageNumber: pNum,
            },
          };
        });

        const tPageStart = performance.now();
        let pageLoadMs = 0;
        let coarseOrientMs = 0;
        let lineDetectMs = 0;
        let lineRenderMs = 0;
        let lineWorkerMs = 0;
        let fallbackDetectMs = 0;
        let textSkewRenderMs = 0;
        let textSkewDetMs = 0;
        let straightenMs = 0;
        let straightenRenderMs = 0;
        let straightenCanvasMs = 0;
        let straightenPdfMs = 0;
        const verifyPreTextMs = 0;
        let verifyPostLineMs = 0;
        let verifyPostTextMs = 0;
        let verifyPostLineRenderMs = 0;
        let verifyPostTextRenderMs = 0;
        let coarseDelta: 0 | 90 | 180 | 270 = 0;

        // Per-page pre-deskew snapshot slice for selective per-page revert
        const prePageAnnotations = workingAnnotations.filter((a) => a.pageNumber === pNum);
        const prePageDimension = workingDimensions[pNum];
        const prePageDetectedLines = workingDetectedLines[pNum] || [];
        const prePageOcrBlocks = workingOcrBlocks.filter((b) => b.pageNumber === pNum);
        const prePageOcrMeta = workingOcrMeta[pNum];

        const tLoad1 = performance.now();
        let transient = await loadInitialTransientPage(pNum);
        pageLoadMs += Math.round(performance.now() - tLoad1);

        try {
          if (abortCtrl.signal.aborted) break;

          if (options.detectCoarseFirst && engine.detectPageOrientation) {
            const tCoarseStart = performance.now();
            const orient = await engine.detectPageOrientation(transient.page, abortCtrl.signal);
            if (abortCtrl.signal.aborted) break;
            if (orient.recommendedDeltaDeg !== 0) {
              coarseDelta = orient.recommendedDeltaDeg;
              const doc = await ensureWorkingPdfDoc();
              const targetPdfPage = doc.getPage(pNum - 1);
              if (targetPdfPage) {
                const curRot = targetPdfPage.getRotation().angle;
                const nextRot = (((curRot + coarseDelta) % 360) + 360) % 360;
                targetPdfPage.setRotation(degrees(nextRot));
              }
              workingAnnotations = rotateAnnotationsForPages(
                workingAnnotations,
                [pNum],
                coarseDelta,
                {
                  recalculateMeasureText: measureSettings.recalculateOnRotate,
                  defaultMeasureSettings: measureSettings,
                  pageDimensions: workingDimensions,
                }
              );
              const existingDim = workingDimensions[pNum];
              if (existingDim) {
                const swapsAxes = coarseDelta === 90 || coarseDelta === 270;
                workingDimensions[pNum] = {
                  ...existingDim,
                  width: swapsAxes ? existingDim.height : existingDim.width,
                  height: swapsAxes ? existingDim.width : existingDim.height,
                  rotation: (((existingDim.rotation + coarseDelta) % 360) + 360) % 360,
                };
              }
              workingOcrBlocks = workingOcrBlocks.filter((b) => b.pageNumber !== pNum);
              delete workingOcrMeta[pNum];
              delete workingDetectedLines[pNum];
              coarseRotatedCount++;
              engine.clearDocCache(tabId);
              coarseOrientMs += Math.round(performance.now() - tCoarseStart);

              const tCoarseReload = performance.now();
              transient.cleanup();
              transient = await loadSingleCoarseRotatedPage(doc, pNum);
              pageLoadMs += Math.round(performance.now() - tCoarseReload);
            } else {
              coarseOrientMs += Math.round(performance.now() - tCoarseStart);
            }
          }

          if (abortCtrl.signal.aborted) break;

          const baseVp = transient.page.getViewport({ scale: 1 });
          let lineDetectMs_res: Awaited<
            ReturnType<NonNullable<typeof engine.detectLinesWithSkew>>
          > | null = null;
          if (!options.skipFineDeskew) {
            const tLineStart = performance.now();
            lineDetectMs_res = engine.detectLinesWithSkew
              ? await engine.detectLinesWithSkew({
                  docKey: tabId,
                  jobId,
                  page: transient.page,
                  pageNumber: pNum,
                  force: true,
                  signal: abortCtrl.signal,
                })
              : null;
            lineDetectMs = Math.round(performance.now() - tLineStart);
            lineRenderMs = lineDetectMs_res?.rasterMs ?? 0;
            lineWorkerMs = lineDetectMs_res?.workerMs ?? 0;
          }
          const skewLineResult = lineDetectMs_res;

          if (abortCtrl.signal.aborted) break;

          const linesBefore =
            workingDetectedLines[pNum] && workingDetectedLines[pNum].length > 0
              ? workingDetectedLines[pNum]
              : skewLineResult?.lines || [];

          const preLineAngleDeg: number | null =
            skewLineResult?.skewEstimate && skewLineResult.skewEstimate.source === 'lines'
              ? round4(skewLineResult.skewEstimate.angleDeg)
              : null;
          let preTextAngleDeg: number | null = null;

          const lineSkew = skewLineResult?.skewEstimate ?? null;
          let finalSkew = lineSkew;
          let fallbackDraftBlocks: OcrResultBlock[] | null = null;

          // Only invoke DBNet text-skew fallback when line detection lacks strong consensus
          if (!options.skipFineDeskew && (!lineSkew || lineSkew.isSparseLines)) {
            const tFallbackStart = performance.now();
            let textSkew: typeof lineSkew = null;
            if (engine.detectTextSkew) {
              const textSkewRes = await engine.detectTextSkew({
                docKey: tabId,
                jobId,
                page: transient.page,
                pageNumber: pNum,
                reuseCachedRaster: true,
                force: true,
                signal: abortCtrl.signal,
              });
              textSkew = textSkewRes.skewEstimate;
              textSkewRenderMs += textSkewRes.rasterMs ?? 0;
              textSkewDetMs += textSkewRes.detMs ?? 0;
            } else {
              fallbackDraftBlocks = await engine.recognizePage({
                docKey: tabId,
                jobId,
                page: transient.page,
                speedMode: 'fast',
                spaceGapMultiplier: ocrSpaceGapMultiplierRef.current,
                force: true,
                signal: abortCtrl.signal,
              });
              textSkew = estimateSkewFromOcrBlocks(
                fallbackDraftBlocks,
                baseVp.width,
                baseVp.height
              );
            }
            fallbackDetectMs = Math.round(performance.now() - tFallbackStart);
            if (abortCtrl.signal.aborted) break;

            if (textSkew && textSkew.source !== 'none') {
              preTextAngleDeg = round4(textSkew.angleDeg);
              finalSkew = textSkew;
            } else if (lineSkew && lineSkew.source === 'lines') {
              finalSkew = lineSkew;
            } else {
              finalSkew = textSkew;
            }
          }

          if (abortCtrl.signal.aborted) break;

          if (
            options.skipFineDeskew ||
            !finalSkew ||
            Math.abs(finalSkew.angleDeg) < SKEW_DEADBAND_DEG
          ) {
            let pageColorCleaned = false;
            if (effectiveColorMode !== 'none') {
              const docForColor = await ensureWorkingPdfDoc();
              await syncMidBatchRevertsIntoWorkingDoc(docForColor, pNum);
              const tColorStart = performance.now();
              const colorRes = await straightenPdfPage(workingBytes, transient.page, 0, {
                pageNumber: pNum,
                existingPdfDoc: docForColor,
                colorMode: effectiveColorMode,
              });
              straightenMs = Math.round(performance.now() - tColorStart);
              straightenRenderMs = colorRes.renderMs;
              straightenCanvasMs = colorRes.canvasMs;
              straightenPdfMs = colorRes.pdfSaveMs;
              if (abortCtrl.signal.aborted) break;
              if (colorRes.colorCleaned) {
                pageColorCleaned = true;
                colorCleanedCount++;
                colorCleanedOnlyCount++;
                workingBytes = colorRes.nextPdfBytes;
                workingDimensions[pNum] = {
                  pageNumber: pNum,
                  width: colorRes.pageWidthPt,
                  height: colorRes.pageHeightPt,
                  rotation: 0,
                };
              }
            }

            const nextLines = linesBefore.length > 0 ? linesBefore : workingDetectedLines[pNum];
            if (nextLines && nextLines.length > 0) {
              workingDetectedLines[pNum] = nextLines;
              workingOcrMeta[pNum] = {
                ...workingOcrMeta[pNum],
                pageNumber: pNum,
                ocrCompleted: workingOcrMeta[pNum]?.ocrCompleted ?? false,
                lineDetectCompleted: true,
                lineDetectAutoSkipped: false,
                lineDetectCompletedAt: Date.now(),
              };
            }
            if (fallbackDraftBlocks && fallbackDraftBlocks.length > 0) {
              workingOcrBlocks = [
                ...workingOcrBlocks.filter((b) => b.pageNumber !== pNum),
                ...fallbackDraftBlocks,
              ];
              workingOcrMeta[pNum] = {
                ...workingOcrMeta[pNum],
                pageNumber: pNum,
                ocrCompleted: true,
                ocrSpeedMode: 'fast',
                ocrCompletedAt: Date.now(),
              };
            }

            const bytesMutated = coarseDelta !== 0 || pageColorCleaned;
            if (
              bytesMutated ||
              (nextLines && nextLines.length > 0) ||
              (fallbackDraftBlocks && fallbackDraftBlocks.length > 0)
            ) {
              await runWithDeskewPdfLock(tabId, async () => {
                if (abortCtrl.signal.aborted) return;
                if (bytesMutated) {
                  await ensureDeskewUndoPoint(pNum);
                  const doc = await ensureWorkingPdfDoc();
                  const hadNewReverts = await syncMidBatchRevertsIntoWorkingDoc(doc, pNum);
                  const commitBytes =
                    pageColorCleaned && !hadNewReverts
                      ? workingBytes
                      : await doc.save({ useObjectStreams: false });
                  workingBytes = commitBytes;
                  pendingBinaryPersistBytes = commitBytes;
                  const skipEagerPdfJs = pageRenderCache.isPdfiumAvailable();
                  if (skipEagerPdfJs) {
                    releaseLazyPdfJsDocForTab(tabId, { destroyInCache: true });
                  }
                  const nextDoc = skipEagerPdfJs
                    ? null
                    : await pageRenderCache.getOrLoadTabPdfDoc(tabId, commitBytes);
                  await pageRenderCache.applyStructuralCacheTransform(
                    tabId,
                    { kind: 'deskew', pages: [pNum] },
                    'forward'
                  );
                  const nextRev = pageRenderCache.getTabRevision(tabId);
                  if (skipEagerPdfJs) {
                    await pageRenderCache.registerPdfiumDocument({
                      docKey: tabId,
                      revision: nextRev,
                      filePath: null,
                      bytes: commitBytes,
                      useDiskPath: false,
                    });
                  }
                  clearPageDataHubRevision(tabId, nextRev);
                  invalidateDocSnapTargets(tabId);
                  const freshDims = await readFreshPageDimensionsFromDoc(nextDoc, [pNum], commitBytes);
                  if (freshDims[pNum]) {
                    workingDimensions[pNum] = freshDims[pNum];
                  }
                  if (activeDocTabIdRef.current === tabId) {
                    pdfDocForBytesRef.current = commitBytes;
                    pdfBytesRef.current = commitBytes;
                    setPdfDoc(nextDoc);
                    setPdfDocRevision(nextRev);
                    setPdfBytes(commitBytes);
                  }
                }
                if (activeDocTabIdRef.current === tabId) {
                  if (coarseDelta !== 0) {
                    const nextPageAnnots = workingAnnotations.filter((a) => a.pageNumber === pNum);
                    setAnnotations((prev) => [
                      ...prev.filter((a) => a.pageNumber !== pNum),
                      ...nextPageAnnots,
                    ]);
                    setSearchMatches([]);
                  }
                  if (bytesMutated && workingDimensions[pNum]) {
                    setPageDimensions((prev) => ({
                      ...prev,
                      [pNum]: workingDimensions[pNum],
                    }));
                  }
                  if (nextLines && nextLines.length > 0) {
                    setDetectedLinesByPage((prev) => ({ ...prev, [pNum]: nextLines }));
                  }
                  if (fallbackDraftBlocks && fallbackDraftBlocks.length > 0) {
                    setOcrBlocks((prev) => [
                      ...prev.filter((b) => b.pageNumber !== pNum),
                      ...fallbackDraftBlocks!,
                    ]);
                  }
                  if (workingOcrMeta[pNum]) {
                    setOcrPageMeta((prev) => ({ ...prev, [pNum]: workingOcrMeta[pNum] }));
                  }
                }
                setDocTabs((prevTabs) =>
                  prevTabs.map((t) => {
                    if (t.id !== tabId) return t;
                    const nextAnnots =
                      coarseDelta !== 0
                        ? [
                            ...t.annotations.filter((a) => a.pageNumber !== pNum),
                            ...workingAnnotations.filter((a) => a.pageNumber === pNum),
                          ]
                        : t.annotations;
                    const nextDims =
                      bytesMutated && workingDimensions[pNum]
                        ? { ...t.pageDimensions, [pNum]: workingDimensions[pNum] }
                        : t.pageDimensions;
                    const nextTabLines =
                      nextLines && nextLines.length > 0
                        ? { ...t.detectedLinesByPage, [pNum]: nextLines }
                        : t.detectedLinesByPage;
                    const nextTabOcrBlocks =
                      fallbackDraftBlocks && fallbackDraftBlocks.length > 0
                        ? [
                            ...t.ocrBlocks.filter((b) => b.pageNumber !== pNum),
                            ...fallbackDraftBlocks,
                          ]
                        : t.ocrBlocks;
                    const nextTabOcrMeta = workingOcrMeta[pNum]
                      ? { ...t.ocrPageMeta, [pNum]: workingOcrMeta[pNum] }
                      : t.ocrPageMeta;
                    const updatedTab: PdfDocumentTab = {
                      ...t,
                      pdfBytes: bytesMutated ? workingBytes : t.pdfBytes,
                      annotations: nextAnnots,
                      pageDimensions: nextDims,
                      detectedLinesByPage: nextTabLines,
                      ocrBlocks: nextTabOcrBlocks,
                      ocrPageMeta: nextTabOcrMeta,
                      updatedAt: Date.now(),
                    };
                    void savePersistedTabState(extractTabStateForStorage(updatedTab));
                    return updatedTab;
                  })
                );
              });
            }

            const verifyMs = verifyPreTextMs;
            const totalMs = Math.round(performance.now() - tPageStart);
            const renderMs = lineRenderMs + textSkewRenderMs + straightenRenderMs;
            const textSkewMs = fallbackDetectMs + verifyPreTextMs;
            const accountedMs =
              pageLoadMs +
              coarseOrientMs +
              lineDetectMs +
              fallbackDetectMs +
              straightenMs +
              verifyMs;
            const unaccountedMs = Math.max(0, totalMs - accountedMs);

            const diag: DeskewRunDiagnostics = {
              pageNumber: pNum,
              detectedAngleDeg: round4(finalSkew?.angleDeg ?? 0),
              rawDetectedAngleDeg:
                typeof finalSkew?.rawDetectedAngleDeg === 'number'
                  ? round4(finalSkew.rawDetectedAngleDeg)
                  : null,
              medianLineAngleDeg:
                typeof finalSkew?.medianLineAngleDeg === 'number'
                  ? round4(finalSkew.medianLineAngleDeg)
                  : null,
              appliedAngleDeg: 0,
              preLineAngleDeg,
              preTextAngleDeg,
              postLineAngleDeg: null,
              postTextAngleDeg: null,
              coarseRotationAppliedDeg: coarseDelta,
              source: finalSkew?.source ?? 'none',
              outcome: coarseDelta !== 0 ? 'auto-rotated-only' : 'skipped-deadband',
              reverted: false,
              colorModeApplied: pageColorCleaned ? effectiveColorMode : undefined,
              classification: 'none',
              confidence: finalSkew?.confidence ?? 0,
              lineCountUsed: finalSkew?.lineCountUsed ?? 0,
              boxCountUsed: finalSkew?.ocrBlockCountUsed ?? 0,
              pageLoadMs,
              coarseOrientMs,
              renderMs,
              lineDetectMs,
              lineRenderMs,
              lineWorkerMs,
              fallbackDetectMs,
              textSkewMs,
              textSkewRenderMs,
              textSkewDetMs,
              straightenMs,
              straightenRenderMs,
              straightenCanvasMs,
              straightenPdfMs,
              verifyMs,
              verifyPreTextMs,
              verifyPostLineMs: 0,
              verifyPostTextMs: 0,
              unaccountedMs,
              totalMs,
              timestamp: Date.now(),
            };

            evaluatedCount++;
            sumPageMs += totalMs;
            if (coarseDelta !== 0) autoRotatedOnlyCount++;
            else skippedDeadbandCount++;

            if (coarseDelta !== 0 || pageColorCleaned) {
              const tabHist = (pageTransformHistoryByTabRef.current[tabId] ??= {});
              const prevHist = tabHist[pNum] || {
                coarseDeg: 0,
                manualDeg: 0,
                isDeskewed: false,
                isColorCleaned: false,
              };
              tabHist[pNum] = {
                ...prevHist,
                coarseDeg:
                  coarseDelta !== 0
                    ? (((prevHist.coarseDeg + coarseDelta) % 360) + 360) % 360
                    : prevHist.coarseDeg,
                isColorCleaned: prevHist.isColorCleaned || pageColorCleaned,
              };
              setPageTransformRevision((n) => n + 1);
            }

            setDeskewDiagnosticsByTab((prev) => ({
              ...prev,
              [tabId]: {
                ...(prev[tabId] || {}),
                [pNum]: diag,
              },
            }));
          } else {
            const docForStraighten = await ensureWorkingPdfDoc();
            await syncMidBatchRevertsIntoWorkingDoc(docForStraighten, pNum);

            const tStraightenStart = performance.now();
            const res = await straightenPdfPage(workingBytes, transient.page, finalSkew.angleDeg, {
              pageNumber: pNum,
              existingPdfDoc: docForStraighten,
              returnCanvas: true,
              colorMode: effectiveColorMode,
            });
            const pageColorCleaned = Boolean(res.colorCleaned);
            if (pageColorCleaned) {
              colorCleanedCount++;
            }
            straightenMs = Math.round(performance.now() - tStraightenStart);
            straightenRenderMs = res.renderMs;
            straightenCanvasMs = res.canvasMs;
            straightenPdfMs = res.pdfSaveMs;

            try {
              if (abortCtrl.signal.aborted) break;

              workingBytes = res.nextPdfBytes;
              workingAnnotations = transformAnnotationsForArbitraryRotation(
                workingAnnotations,
                pNum,
                res.pageWidthPt,
                res.pageHeightPt,
                res.correctionDeg
              );
              workingDimensions[pNum] = {
                pageNumber: pNum,
                width: res.pageWidthPt,
                height: res.pageHeightPt,
                rotation: 0,
              };
              workingOcrBlocks = workingOcrBlocks.filter((b) => b.pageNumber !== pNum);
              delete workingOcrMeta[pNum];
              delete workingDetectedLines[pNum];

              // Post-rotation verification & line re-scan directly from dstCanvas (no PDF.js reload/re-render)
              let postLineAngleDeg: number | null = null;
              let postTextAngleDeg: number | null = null;
              let postLineIsSparse = true;
              engine.clearDocCache(tabId);

              const resolvedSource =
                finalSkew.source === 'text-geometry' ? 'text-geometry' : 'lines';

              if (!abortCtrl.signal.aborted && res.canvas) {
                if (engine.detectLinesWithSkew) {
                  const tPostLineStart = performance.now();
                  try {
                    const postLineRes = await engine.detectLinesWithSkew({
                      docKey: tabId,
                      jobId,
                      page: transient.page,
                      pageNumber: pNum,
                      sourceCanvas: res.canvas,
                      sourcePageSizePt: {
                        width: res.pageWidthPt,
                        height: res.pageHeightPt,
                      },
                      force: true,
                      signal: abortCtrl.signal,
                    });
                    verifyPostLineRenderMs = postLineRes.rasterMs ?? 0;
                    postLineIsSparse = postLineRes.skewEstimate.isSparseLines;
                    if (postLineRes.skewEstimate.source === 'lines') {
                      postLineAngleDeg = round4(postLineRes.skewEstimate.angleDeg);
                    }
                    if (postLineRes.lines.length > 0) {
                      workingDetectedLines[pNum] = postLineRes.lines;
                      workingOcrMeta[pNum] = {
                        ...workingOcrMeta[pNum],
                        pageNumber: pNum,
                        ocrCompleted: false,
                        lineDetectCompleted: true,
                        lineDetectAutoSkipped: false,
                        lineDetectCompletedAt: Date.now(),
                      };
                    }
                  } catch (err) {
                    if (err instanceof DOMException && err.name === 'AbortError') throw err;
                  }
                  verifyPostLineMs = Math.round(performance.now() - tPostLineStart);
                }

                // Only run post-rotation text skew check if page relied on text-geometry/OCR or post-line consensus is sparse
                if (
                  !abortCtrl.signal.aborted &&
                  engine.detectTextSkew &&
                  (resolvedSource !== 'lines' || postLineIsSparse)
                ) {
                  const tPostTextStart = performance.now();
                  try {
                    const postTextRes = await engine.detectTextSkew({
                      docKey: tabId,
                      jobId,
                      page: transient.page,
                      pageNumber: pNum,
                      sourceCanvas: res.canvas,
                      sourcePageSizePt: {
                        width: res.pageWidthPt,
                        height: res.pageHeightPt,
                      },
                      force: true,
                      signal: abortCtrl.signal,
                    });
                    verifyPostTextRenderMs = postTextRes.rasterMs ?? 0;
                    textSkewDetMs += postTextRes.detMs ?? 0;
                    if (postTextRes.skewEstimate.source !== 'none') {
                      postTextAngleDeg = round4(postTextRes.skewEstimate.angleDeg);
                    }
                  } catch (err) {
                    if (err instanceof DOMException && err.name === 'AbortError') throw err;
                  }
                  verifyPostTextMs = Math.round(performance.now() - tPostTextStart);
                }
              }

              if (abortCtrl.signal.aborted) break;

              const verifyMs = verifyPreTextMs + verifyPostLineMs + verifyPostTextMs;
              const totalMs = Math.round(performance.now() - tPageStart);
              const renderMs =
                lineRenderMs +
                textSkewRenderMs +
                straightenRenderMs +
                verifyPostLineRenderMs +
                verifyPostTextRenderMs;
              const textSkewMs = fallbackDetectMs + verifyPreTextMs + verifyPostTextMs;
              const accountedMs =
                pageLoadMs +
                coarseOrientMs +
                lineDetectMs +
                fallbackDetectMs +
                straightenMs +
                verifyMs;
              const unaccountedMs = Math.max(0, totalMs - accountedMs);

              const diag: DeskewRunDiagnostics = {
                pageNumber: pNum,
                detectedAngleDeg: round4(finalSkew.angleDeg),
                rawDetectedAngleDeg:
                  typeof finalSkew.rawDetectedAngleDeg === 'number'
                    ? round4(finalSkew.rawDetectedAngleDeg)
                    : null,
                medianLineAngleDeg:
                  typeof finalSkew.medianLineAngleDeg === 'number'
                    ? round4(finalSkew.medianLineAngleDeg)
                    : null,
                appliedAngleDeg: round4(res.correctionDeg),
                preLineAngleDeg,
                preTextAngleDeg,
                postLineAngleDeg,
                postTextAngleDeg,
                coarseRotationAppliedDeg: coarseDelta,
                source: resolvedSource,
                outcome: 'straightened',
                reverted: false,
                colorModeApplied: pageColorCleaned ? effectiveColorMode : undefined,
                classification: finalSkew.classification,
                confidence: finalSkew.confidence,
                lineCountUsed: finalSkew.lineCountUsed,
                boxCountUsed: finalSkew.ocrBlockCountUsed,
                pageLoadMs,
                coarseOrientMs,
                renderMs,
                lineDetectMs,
                lineRenderMs,
                lineWorkerMs,
                fallbackDetectMs,
                textSkewMs,
                textSkewRenderMs: textSkewRenderMs + verifyPostTextRenderMs,
                textSkewDetMs,
                straightenMs,
                straightenRenderMs,
                straightenCanvasMs,
                straightenPdfMs,
                verifyMs,
                verifyPreTextMs,
                verifyPostLineMs,
                verifyPostTextMs,
                unaccountedMs,
                totalMs,
                timestamp: Date.now(),
              };

              const notice = buildSkewNotice(finalSkew);
              noticesByPage[pNum] = notice;
              const newItem: StraightenInspectionItem = {
                pageNumber: pNum,
                skewDeg: round4(finalSkew.angleDeg),
                appliedCorrectionDeg: round4(res.correctionDeg),
                coarseRotationAppliedDeg: coarseDelta,
                severity: finalSkew.classification === 'mild' ? 'mild' : 'significant',
                source: resolvedSource,
                confidence: finalSkew.confidence,
                lineCountUsed: finalSkew.lineCountUsed,
                ocrBlockCountUsed: finalSkew.ocrBlockCountUsed,
                preLineAngleDeg,
                preTextAngleDeg,
                postLineAngleDeg,
                postTextAngleDeg,
                notice,
                colorCleaned: pageColorCleaned,
                colorModeApplied: pageColorCleaned ? effectiveColorMode : undefined,
                previousPageAnnotations: prePageAnnotations,
                previousPageDimension: prePageDimension,
                previousDetectedLines: prePageDetectedLines,
                previousOcrBlocks: prePageOcrBlocks,
                previousOcrPageMeta: prePageOcrMeta,
              };

              // Atomically commit this finished page so live Keep/Revert works immediately while later pages continue
              await runWithDeskewPdfLock(tabId, async () => {
                if (abortCtrl.signal.aborted) return;

                await ensureDeskewUndoPoint(pNum);
                let commitBytes = workingBytes;
                const hadNewReverts = await syncMidBatchRevertsIntoWorkingDoc(
                  docForStraighten,
                  pNum
                );
                if (hadNewReverts) {
                  commitBytes = await docForStraighten.save({ useObjectStreams: false });
                }
                workingBytes = commitBytes;
                pendingBinaryPersistBytes = commitBytes;
                const skipEagerPdfJs = pageRenderCache.isPdfiumAvailable();
                if (skipEagerPdfJs) {
                  releaseLazyPdfJsDocForTab(tabId, { destroyInCache: true });
                }
                const nextDoc = skipEagerPdfJs
                  ? null
                  : await pageRenderCache.getOrLoadTabPdfDoc(tabId, commitBytes);
                await pageRenderCache.applyStructuralCacheTransform(
                  tabId,
                  { kind: 'deskew', pages: [pNum] },
                  'forward'
                );
                const nextRev = pageRenderCache.getTabRevision(tabId);
                if (skipEagerPdfJs) {
                  await pageRenderCache.registerPdfiumDocument({
                    docKey: tabId,
                    revision: nextRev,
                    filePath: null,
                    bytes: commitBytes,
                    useDiskPath: false,
                  });
                }
                clearPageDataHubRevision(tabId, nextRev);
                invalidateDocSnapTargets(tabId);
                const freshDims = await readFreshPageDimensionsFromDoc(nextDoc, [pNum], commitBytes);
                if (freshDims[pNum]) {
                  workingDimensions[pNum] = freshDims[pNum];
                }

                if (activeDocTabIdRef.current === tabId) {
                  pdfDocForBytesRef.current = commitBytes;
                  pdfBytesRef.current = commitBytes;
                  const nextPageAnnots = workingAnnotations.filter((a) => a.pageNumber === pNum);
                  setPdfDoc(nextDoc);
                  setPdfDocRevision(nextRev);
                  setAnnotations((prev) => [
                    ...prev.filter((a) => a.pageNumber !== pNum),
                    ...nextPageAnnots,
                  ]);
                  setPageDimensions((prev) => ({
                    ...prev,
                    [pNum]: workingDimensions[pNum],
                  }));
                  setOcrBlocks((prev) => prev.filter((b) => b.pageNumber !== pNum));
                  setOcrPageMeta((prev) => {
                    const next = { ...prev };
                    if (workingOcrMeta[pNum]) next[pNum] = workingOcrMeta[pNum];
                    else delete next[pNum];
                    return next;
                  });
                  setDetectedLinesByPage((prev) => {
                    const next = { ...prev };
                    if (workingDetectedLines[pNum]) next[pNum] = workingDetectedLines[pNum];
                    else delete next[pNum];
                    return next;
                  });
                  setSearchMatches([]);
                  setPdfBytes(commitBytes);
                }
                setDocTabs((prevTabs) =>
                  prevTabs.map((t) => {
                    if (t.id !== tabId) return t;
                    const nextAnnots = [
                      ...t.annotations.filter((a) => a.pageNumber !== pNum),
                      ...workingAnnotations.filter((a) => a.pageNumber === pNum),
                    ];
                    const nextDims = {
                      ...t.pageDimensions,
                      [pNum]: workingDimensions[pNum],
                    };
                    const nextOcrMeta = { ...t.ocrPageMeta };
                    if (workingOcrMeta[pNum]) nextOcrMeta[pNum] = workingOcrMeta[pNum];
                    else delete nextOcrMeta[pNum];
                    const nextLines = { ...t.detectedLinesByPage };
                    if (workingDetectedLines[pNum]) nextLines[pNum] = workingDetectedLines[pNum];
                    else delete nextLines[pNum];
                    const updatedTab: PdfDocumentTab = {
                      ...t,
                      pdfBytes: commitBytes,
                      annotations: nextAnnots,
                      pageDimensions: nextDims,
                      ocrBlocks: t.ocrBlocks.filter((b) => b.pageNumber !== pNum),
                      ocrPageMeta: nextOcrMeta,
                      detectedLinesByPage: nextLines,
                      updatedAt: Date.now(),
                    };
                    void savePersistedTabState(extractTabStateForStorage(updatedTab));
                    return updatedTab;
                  })
                );

                // Append this page to StraightenInspectionBar right away
                setStraightenInspectionByTab((prev) => {
                  const existing = prev[tabId];
                  const revertedArr = Array.from(deskewRevertedPagesByTabRef.current[tabId] || []);
                  const keptArr = Array.from(deskewKeptPagesByTabRef.current[tabId] || []);
                  if (!existing) {
                    return {
                      ...prev,
                      [tabId]: {
                        items: [newItem],
                        activeIndex: 0,
                        keptPageNumbers: keptArr,
                        revertedPageNumbers: revertedArr,
                        previousPdfBytes: batchPreBytes,
                        previousAllAnnotations: batchPreAnnots,
                        previousAllPageDimensions: batchPreDimensions,
                        previousAllOcrBlocks: batchPreOcrBlocks,
                        previousAllOcrPageMeta: batchPreOcrMeta,
                        previousAllDetectedLines: batchPreDetectedLines,
                      },
                    };
                  }
                  const nextItems = existing.items.some((it) => it.pageNumber === pNum)
                    ? existing.items.map((it) => (it.pageNumber === pNum ? newItem : it))
                    : [...existing.items, newItem];
                  return {
                    ...prev,
                    [tabId]: {
                      ...existing,
                      items: nextItems,
                      keptPageNumbers: keptArr,
                      revertedPageNumbers: revertedArr,
                    },
                  };
                });
              });

              evaluatedCount++;
              liveStraightenedCount++;
              sumPageMs += totalMs;

              {
                const tabHist = (pageTransformHistoryByTabRef.current[tabId] ??= {});
                const prevHist = tabHist[pNum] || {
                  coarseDeg: 0,
                  manualDeg: 0,
                  isDeskewed: false,
                  isColorCleaned: false,
                };
                tabHist[pNum] = {
                  ...prevHist,
                  coarseDeg:
                    coarseDelta !== 0
                      ? (((prevHist.coarseDeg + coarseDelta) % 360) + 360) % 360
                      : prevHist.coarseDeg,
                  isDeskewed: true,
                  isColorCleaned: prevHist.isColorCleaned || pageColorCleaned,
                };
                setPageTransformRevision((n) => n + 1);
              }

              setDeskewDiagnosticsByTab((prev) => ({
                ...prev,
                [tabId]: {
                  ...(prev[tabId] || {}),
                  [pNum]: diag,
                },
              }));
            } finally {
              if (res.canvas) {
                res.canvas.width = 0;
                res.canvas.height = 0;
              }
            }
          }

          setDeskewJobsByTab((prev) => {
            const cur = prev[tabId];
            if (!cur || cur.jobId !== jobId) return prev;
            return {
              ...prev,
              [tabId]: {
                ...cur,
                completedCount: pageIdx + 1,
                straightenedCount: liveStraightenedCount,
              },
            };
          });
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            break;
          }
          throw err;
        } finally {
          transient.cleanup();
        }
      }

      // Persist consolidated PDF bytes to IndexedDB once per batch (unless a newer live revert already persisted)
      if (pendingBinaryPersistBytes) {
        await runWithDeskewPdfLock(tabId, async () => {
          const hasUnappliedLiveRevert = Array.from(
            deskewRevertedPagesByTabRef.current[tabId] || []
          ).some((rp) => !appliedRevertsInWorkingDoc.has(rp));
          if (!hasUnappliedLiveRevert && pendingBinaryPersistBytes) {
            void savePersistedTabBinary(tabId, baseRawBytes, pendingBinaryPersistBytes);
          }
        });
      }

      const wasCancelled = abortCtrl.signal.aborted;
      const wallTotalMs = Math.round(performance.now() - tBatchStart);
      let keepAllWhenDoneApplied = false;

      if (wasCancelled) {
        // On cancellation, disarm queued Keep All When Done so finished pages stay inspectable
        deskewKeepAllWhenDoneByTabRef.current[tabId] = false;
      } else if (deskewKeepAllWhenDoneByTabRef.current[tabId]) {
        const keptSet = (deskewKeptPagesByTabRef.current[tabId] ??= new Set<number>());
        const revertedSet = deskewRevertedPagesByTabRef.current[tabId] || new Set<number>();
        for (const pStr of Object.keys(noticesByPage)) {
          const pn = Number(pStr);
          if (!revertedSet.has(pn)) {
            keptSet.add(pn);
          }
        }
        setStraightenInspectionByTab((prev) => ({ ...prev, [tabId]: null }));
        keepAllWhenDoneApplied = true;
      }

      const revertedCount = deskewRevertedPagesByTabRef.current[tabId]?.size ?? 0;
      const keptCount = deskewKeptPagesByTabRef.current[tabId]?.size ?? 0;

      setDeskewBatchSummaryByTab((prev) => ({
        ...prev,
        [tabId]: {
          totalPagesTargeted: sortedPages.length,
          totalPagesEvaluated: evaluatedCount,
          straightenedCount: Math.max(0, liveStraightenedCount - revertedCount),
          skippedDeadbandCount,
          autoRotatedOnlyCount,
          revertedCount,
          keptCount,
          wallTotalMs,
          sumPageMs,
          cancelled: wasCancelled,
          keepAllWhenDoneApplied,
          startedAt: prev[tabId]?.startedAt ?? Date.now(),
          finishedAt: Date.now(),
        },
      }));

      engine.clearDocCache(tabId);

      if (wasCancelled) {
        showToast(
          liveStraightenedCount > 0
            ? `Deskew cancelled (${evaluatedCount}/${sortedPages.length} evaluated). Finished pages remain inspectable.`
            : `Deskew cancelled (${evaluatedCount}/${sortedPages.length} evaluated).`
        );
      } else if (keepAllWhenDoneApplied) {
        showToast(`Kept all ${keptCount} straightened page(s).`);
      } else if (liveStraightenedCount === 1) {
        const onlyPage = Number(Object.keys(noticesByPage)[0]);
        if (onlyPage && noticesByPage[onlyPage]) {
          showToast(noticesByPage[onlyPage]);
        } else {
          showToast('Straightened 1 page.');
        }
      } else if (liveStraightenedCount > 1) {
        showToast(
          `Straightened ${liveStraightenedCount} of ${sortedPages.length} pages. Use the inspection bar to review.`
        );
      } else if (colorCleanedOnlyCount > 0) {
        const colorToastMsg =
          effectiveColorMode === 'whiten-background'
            ? `Whitened scan background on ${colorCleanedOnlyCount} page${
                colorCleanedOnlyCount === 1 ? '' : 's'
              }`
            : effectiveColorMode === 'grayscale'
            ? `Converted ${colorCleanedOnlyCount} page${
                colorCleanedOnlyCount === 1 ? '' : 's'
              } to grayscale`
            : coarseRotatedCount > 0
            ? `Auto-rotated ${coarseRotatedCount} page(s) & auto-cleaned scan tint`
            : 'Auto-cleaned scan tint';
        showToast(colorToastMsg, {
          label: 'Undo',
          onClick: () => handleUndoRef.current(),
        });
      } else if (coarseRotatedCount > 0) {
        showToast(
          options.skipFineDeskew
            ? `Auto-rotated ${coarseRotatedCount} page(s).`
            : `Auto-rotated ${coarseRotatedCount} page(s); fine skew was below ${SKEW_DEADBAND_DEG}°.`
        );
      } else if (options.skipFineDeskew) {
        showToast(
          effectiveColorMode !== 'none'
            ? 'Pages already appear clean and upright.'
            : 'Page orientation already appears upright.'
        );
      } else {
        showToast(
          options.detectCoarseFirst
            ? `Page orientation is upright and skew is below ${SKEW_DEADBAND_DEG}°.`
            : sortedPages.length > 1
            ? `All pages have skew below ${SKEW_DEADBAND_DEG}° — already straight.`
            : `Skew is below ${SKEW_DEADBAND_DEG}° — page already appears straight.`
        );
      }

      return {
        tabId,
        workingBytes,
        evaluatedCount,
        straightenedCount: liveStraightenedCount,
        coarseRotatedCount,
        colorCleanedCount,
        cancelled: wasCancelled,
      };
    } catch (err) {
      console.error('Auto-rotate / straighten failed:', err);
      showToast('Could not straighten or auto-rotate the page.');
      return null;
    } finally {
      if (batchInitialTask) {
        try {
          void batchInitialTask.destroy();
        } catch {
          // ignore
        }
      }
      if (deskewJobAbortRefs.current[tabId] === abortCtrl) {
        delete deskewJobAbortRefs.current[tabId];
      }
      setDeskewJobsByTab((prev) => {
        if (prev[tabId]?.jobId !== jobId) return prev;
        const next = { ...prev };
        delete next[tabId];
        return next;
      });
    }
  };

  const handleToggleKeepAllWhenDone = useCallback(() => {
    if (!activeDocTabId) return;
    const tabId = activeDocTabId;
    if (!deskewJobsByTab[tabId]) return;
    const nextArmed = !deskewKeepAllWhenDoneByTabRef.current[tabId];
    deskewKeepAllWhenDoneByTabRef.current[tabId] = nextArmed;
    setDeskewJobsByTab((prev) => {
      const existing = prev[tabId];
      if (!existing) return prev;
      return {
        ...prev,
        [tabId]: {
          ...existing,
          keepAllWhenDone: nextArmed,
        },
      };
    });
    showToast(
      nextArmed
        ? 'Keep All When Done armed for finished pages.'
        : 'Keep All When Done disarmed.'
    );
  }, [activeDocTabId, deskewJobsByTab, setDeskewJobsByTab, showToast]);

  const handleCycleStraightenPage = useCallback(
    (delta: -1 | 1) => {
      if (!activeDocTabId) return;
      const inspection = straightenInspectionByTab[activeDocTabId];
      if (!inspection || inspection.items.length <= 1) return;
      const len = inspection.items.length;
      const nextIndex = (inspection.activeIndex + delta + len) % len;
      const nextItem = inspection.items[nextIndex];
      setStraightenInspectionByTab((prev) => {
        const cur = prev[activeDocTabId];
        if (!cur || cur.items.length <= 1) return prev;
        const clamped = (cur.activeIndex + delta + cur.items.length) % cur.items.length;
        return {
          ...prev,
          [activeDocTabId]: {
            ...cur,
            activeIndex: clamped,
          },
        };
      });
      if (nextItem) {
        jumpToPage(nextItem.pageNumber);
      }
    },
    [activeDocTabId, jumpToPage, setStraightenInspectionByTab, straightenInspectionByTab]
  );

  const handleKeepStraighten = useCallback(() => {
    if (!activeDocTabId) return;
    const tabId = activeDocTabId;
    const inspection = straightenInspectionByTab[tabId];
    if (!inspection || inspection.items.length === 0) {
      setStraightenInspectionByTab((prev) => ({ ...prev, [tabId]: null }));
      return;
    }
    const safeIdx = Math.max(0, Math.min(inspection.items.length - 1, inspection.activeIndex));
    const keptItem = inspection.items[safeIdx];
    const pNum = keptItem.pageNumber;

    (deskewKeptPagesByTabRef.current[tabId] ??= new Set<number>()).add(pNum);
    const totalKept = deskewKeptPagesByTabRef.current[tabId].size;

    setDeskewBatchSummaryByTab((prev) => {
      const cur = prev[tabId];
      if (!cur) return prev;
      return { ...prev, [tabId]: { ...cur, keptCount: totalKept } };
    });

    const syncRemaining = inspection.items.filter((it) => it.pageNumber !== pNum);
    const remainingCount = syncRemaining.length;
    const syncNextIdx = Math.min(inspection.activeIndex, Math.max(0, syncRemaining.length - 1));
    const nextPageToJump = syncRemaining.length > 0 ? syncRemaining[syncNextIdx].pageNumber : null;

    setStraightenInspectionByTab((prev) => {
      const cur = prev[tabId];
      if (!cur) return prev;
      const remaining = cur.items.filter((it) => it.pageNumber !== pNum);
      const nextKept = Array.from(deskewKeptPagesByTabRef.current[tabId] || []);
      if (remaining.length === 0) {
        return { ...prev, [tabId]: null };
      }
      const nextIdx = Math.min(cur.activeIndex, remaining.length - 1);
      return {
        ...prev,
        [tabId]: {
          ...cur,
          items: remaining,
          activeIndex: nextIdx,
          keptPageNumbers: nextKept,
        },
      };
    });

    if (nextPageToJump !== null) {
      jumpToPage(nextPageToJump);
      showToast(`Kept Page ${pNum}. ${remainingCount} page(s) left to review.`);
    } else if (deskewJobsByTab[tabId]) {
      showToast(`Kept Page ${pNum}. Waiting for remaining pages...`);
    } else {
      showToast(
        inspection.items.length > 1
          ? `Kept Page ${pNum}. All straightened pages reviewed.`
          : 'Kept straightened scan.'
      );
    }
  }, [
    activeDocTabId,
    deskewJobsByTab,
    jumpToPage,
    setStraightenInspectionByTab,
    showToast,
    straightenInspectionByTab,
  ]);

  const handleKeepAllStraighten = useCallback(() => {
    if (!activeDocTabId) return;
    const tabId = activeDocTabId;
    const inspection = straightenInspectionByTab[tabId];
    const keptSet = (deskewKeptPagesByTabRef.current[tabId] ??= new Set<number>());
    const count = inspection?.items.length ?? 0;
    inspection?.items.forEach((it) => keptSet.add(it.pageNumber));
    setDeskewBatchSummaryByTab((prev) => {
      const cur = prev[tabId];
      if (!cur) return prev;
      return { ...prev, [tabId]: { ...cur, keptCount: keptSet.size } };
    });
    setStraightenInspectionByTab((prev) => ({ ...prev, [tabId]: null }));
    showToast(count > 1 ? `Kept all ${count} straightened pages.` : 'Kept straightened scan.');
  }, [activeDocTabId, setStraightenInspectionByTab, showToast, straightenInspectionByTab]);

  const handleRevertStraighten = useCallback(async () => {
    if (!activeDocTabId || isRevertingStraighten) return;
    const tabId = activeDocTabId;
    const inspection = straightenInspectionByTab[tabId];
    if (!inspection || inspection.items.length === 0) return;

    const safeIdx = Math.max(0, Math.min(inspection.items.length - 1, inspection.activeIndex));
    const item = inspection.items[safeIdx];
    const pNum = item.pageNumber;

    (deskewRevertedPagesByTabRef.current[tabId] ??= new Set<number>()).add(pNum);
    cancelOcrJobForTab(tabId);
    getOcrGeometryEngine().clearDocCache(tabId);
    setIsRevertingStraighten(true);

    const pushedUndoHolder: { blobKey: string | null } = { blobKey: null };
    try {
      await runWithDeskewPdfLock(tabId, async () => {
        const curLiveBytes = pdfBytesRef.current;
        const isBatchActive = Boolean(deskewJobsByTab[tabId]);
        const hasKeptPages = (deskewKeptPagesByTabRef.current[tabId]?.size ?? 0) > 0;
        const canFastSwapFullDoc =
          !isBatchActive && !hasKeptPages && inspection.items.length === 1;

        if (curLiveBytes) {
          const pushed = await pushStructuralUndoPoint({
            tabId,
            label: 'Revert Straighten',
            preBytes: curLiveBytes,
            cacheOp: { kind: 'deskew', pages: [pNum] },
            preAnnotations: annotationsRef.current,
            prePageQueues: pageQueuesRef.current,
            preActiveQueueId: activePageQueueIdRef.current,
            focusPage: pNum,
            prePageDimensions: pageDimensionsRef.current,
            preImportedPageGroups: importedPageGroupsRef.current,
            preOcrBlocks: ocrBlocksRef.current,
            preOcrPageMeta: ocrPageMetaRef.current,
            preDetectedLinesByPage: detectedLinesByPageRef.current,
          });
          pushedUndoHolder.blobKey = pushed?.blobKey ?? null;
        }

        let nextBytes = inspection.previousPdfBytes;
        if (!canFastSwapFullDoc && curLiveBytes) {
          nextBytes = await restorePdfPagesFromSnapshot(
            curLiveBytes,
            inspection.previousPdfBytes,
            [pNum]
          );
        }

        if (canFastSwapFullDoc) {
          setAnnotations(inspection.previousAllAnnotations);
          setPageDimensions(inspection.previousAllPageDimensions);
          setOcrBlocks(inspection.previousAllOcrBlocks);
          setOcrPageMeta(inspection.previousAllOcrPageMeta);
          setDetectedLinesByPage(inspection.previousAllDetectedLines);
        } else {
          setAnnotations((prev) => [
            ...prev.filter((a) => a.pageNumber !== pNum),
            ...item.previousPageAnnotations,
          ]);
          if (item.previousPageDimension) {
            setPageDimensions((prev) => ({
              ...prev,
              [pNum]: item.previousPageDimension!,
            }));
          }
          setOcrBlocks((prev) => [
            ...prev.filter((b) => b.pageNumber !== pNum),
            ...item.previousOcrBlocks,
          ]);
          setOcrPageMeta((prev) => {
            const next = { ...prev };
            if (item.previousOcrPageMeta) next[pNum] = item.previousOcrPageMeta;
            else delete next[pNum];
            return next;
          });
          setDetectedLinesByPage((prev) => ({
            ...prev,
            [pNum]: item.previousDetectedLines,
          }));
        }

        setSearchMatches([]);
        const skipEagerPdfJs = pageRenderCache.isPdfiumAvailable();
        if (skipEagerPdfJs) {
          releaseLazyPdfJsDocForTab(tabId, { destroyInCache: true });
        }
        const nextDoc = skipEagerPdfJs
          ? null
          : await pageRenderCache.getOrLoadTabPdfDoc(tabId, nextBytes);
        await pageRenderCache.applyStructuralCacheTransform(
          tabId,
          { kind: 'deskew', pages: [pNum] },
          'forward'
        );
        const nextRev = pageRenderCache.getTabRevision(tabId);
        if (skipEagerPdfJs) {
          await pageRenderCache.registerPdfiumDocument({
            docKey: tabId,
            revision: nextRev,
            filePath: null,
            bytes: nextBytes,
            useDiskPath: false,
          });
        }
        clearPageDataHubRevision(tabId, nextRev);
        invalidateDocSnapTargets(tabId);
        const freshDims = await readFreshPageDimensionsFromDoc(nextDoc, [pNum], nextBytes);
        if (freshDims[pNum]) {
          setPageDimensions((prev) => ({
            ...prev,
            [pNum]: freshDims[pNum],
          }));
        }
        pdfDocForBytesRef.current = nextBytes;
        pdfBytesRef.current = nextBytes;
        setPdfDoc(nextDoc);
        setPdfDocRevision(nextRev);
        setPdfBytes(nextBytes);
        void savePersistedTabBinary(tabId, originalRawPdfBytes || nextBytes, nextBytes);
      });

      {
        const tabHist = pageTransformHistoryByTabRef.current[tabId];
        if (tabHist?.[pNum]) {
          tabHist[pNum] = {
            coarseDeg:
              (((tabHist[pNum].coarseDeg - item.coarseRotationAppliedDeg) % 360) + 360) % 360,
            manualDeg: tabHist[pNum].manualDeg,
            isDeskewed: false,
            isColorCleaned: item.colorCleaned ? false : tabHist[pNum].isColorCleaned,
          };
          setPageTransformRevision((n) => n + 1);
        }
      }

      const revertedTotal = deskewRevertedPagesByTabRef.current[tabId]?.size ?? 0;

      setDeskewDiagnosticsByTab((prev) => {
        const existing = prev[tabId]?.[pNum];
        if (!existing) return prev;
        return {
          ...prev,
          [tabId]: {
            ...(prev[tabId] || {}),
            [pNum]: {
              ...existing,
              appliedAngleDeg: 0,
              postLineAngleDeg: null,
              postTextAngleDeg: null,
              outcome: 'reverted',
              reverted: true,
              colorModeApplied: undefined,
              timestamp: Date.now(),
            },
          },
        };
      });

      setDeskewBatchSummaryByTab((prev) => {
        const cur = prev[tabId];
        if (!cur) return prev;
        return {
          ...prev,
          [tabId]: {
            ...cur,
            revertedCount: revertedTotal,
            straightenedCount: Math.max(0, cur.straightenedCount - 1),
          },
        };
      });

      const syncRemaining = inspection.items.filter((it) => it.pageNumber !== pNum);
      const syncNextIdx = Math.min(inspection.activeIndex, Math.max(0, syncRemaining.length - 1));
      const nextPageToJump = syncRemaining.length > 0 ? syncRemaining[syncNextIdx].pageNumber : null;

      setStraightenInspectionByTab((prev) => {
        const cur = prev[tabId];
        if (!cur) return prev;
        const remaining = cur.items.filter((it) => it.pageNumber !== pNum);
        const revertedArr = Array.from(deskewRevertedPagesByTabRef.current[tabId] || []);
        if (remaining.length === 0) {
          return { ...prev, [tabId]: null };
        }
        const nextIdx = Math.min(cur.activeIndex, remaining.length - 1);
        return {
          ...prev,
          [tabId]: {
            ...cur,
            items: remaining,
            activeIndex: nextIdx,
            revertedPageNumbers: revertedArr,
          },
        };
      });

      if (nextPageToJump !== null) {
        jumpToPage(nextPageToJump);
      }
      showToast(`Reverted straightening on Page ${pNum}.`);
    } catch (err) {
      rollbackStructuralUndoPoint(tabId, pushedUndoHolder.blobKey);
      console.error('Revert straightening failed:', err);
      showToast(`Could not revert straightening on Page ${pNum}.`);
    } finally {
      setIsRevertingStraighten(false);
    }
  }, [
    activeDocTabId,
    activePageQueueIdRef,
    annotationsRef,
    cancelOcrJobForTab,
    deskewJobsByTab,
    detectedLinesByPageRef,
    importedPageGroupsRef,
    isRevertingStraighten,
    jumpToPage,
    ocrBlocksRef,
    ocrPageMetaRef,
    originalRawPdfBytes,
    pageDimensionsRef,
    pageQueuesRef,
    pageTransformHistoryByTabRef,
    pdfBytesRef,
    pdfDocForBytesRef,
    pushStructuralUndoPoint,
    rollbackStructuralUndoPoint,
    runWithDeskewPdfLock,
    setAnnotations,
    setDetectedLinesByPage,
    setOcrBlocks,
    setOcrPageMeta,
    setPageDimensions,
    setPageTransformRevision,
    setPdfBytes,
    setPdfDoc,
    setPdfDocRevision,
    setSearchMatches,
    setStraightenInspectionByTab,
    showToast,
    straightenInspectionByTab,
  ]);

  const handleRevertAllStraighten = useCallback(async () => {
    if (!activeDocTabId || isRevertingStraighten) return;
    const tabId = activeDocTabId;
    const inspection = straightenInspectionByTab[tabId];
    if (!inspection || inspection.items.length === 0) return;

    const revertedPages = inspection.items.map((it) => it.pageNumber);
    const revertedSet = (deskewRevertedPagesByTabRef.current[tabId] ??= new Set<number>());
    revertedPages.forEach((p) => revertedSet.add(p));

    cancelOcrJobForTab(tabId);
    getOcrGeometryEngine().clearDocCache(tabId);
    setIsRevertingStraighten(true);

    const sortedRevertedPages = Array.from(new Set(revertedPages)).sort((a, b) => a - b);
    const pushedUndoHolder: { blobKey: string | null } = { blobKey: null };
    try {
      await runWithDeskewPdfLock(tabId, async () => {
        const curLiveBytes = pdfBytesRef.current;
        const hasKeptPages = (deskewKeptPagesByTabRef.current[tabId]?.size ?? 0) > 0;
        if (curLiveBytes) {
          const pushed = await pushStructuralUndoPoint({
            tabId,
            label: 'Revert Deskew',
            preBytes: curLiveBytes,
            cacheOp: { kind: 'deskew', pages: sortedRevertedPages },
            preAnnotations: annotationsRef.current,
            prePageQueues: pageQueuesRef.current,
            preActiveQueueId: activePageQueueIdRef.current,
            focusPage: sortedRevertedPages[0] ?? currentPageRef.current,
            prePageDimensions: pageDimensionsRef.current,
            preImportedPageGroups: importedPageGroupsRef.current,
            preOcrBlocks: ocrBlocksRef.current,
            preOcrPageMeta: ocrPageMetaRef.current,
            preDetectedLinesByPage: detectedLinesByPageRef.current,
          });
          pushedUndoHolder.blobKey = pushed?.blobKey ?? null;
        }
        let nextBytes = inspection.previousPdfBytes;
        if (hasKeptPages && curLiveBytes) {
          nextBytes = await restorePdfPagesFromSnapshot(
            curLiveBytes,
            inspection.previousPdfBytes,
            revertedPages
          );
        }

        if (!hasKeptPages) {
          setAnnotations(inspection.previousAllAnnotations);
          setPageDimensions(inspection.previousAllPageDimensions);
          setOcrBlocks(inspection.previousAllOcrBlocks);
          setOcrPageMeta(inspection.previousAllOcrPageMeta);
          setDetectedLinesByPage(inspection.previousAllDetectedLines);
        } else {
          const revertPageSet = new Set(revertedPages);
          setAnnotations((prev) => [
            ...prev.filter((a) => !revertPageSet.has(a.pageNumber)),
            ...inspection.items.flatMap((it) => it.previousPageAnnotations),
          ]);
          setPageDimensions((prev) => {
            const next = { ...prev };
            inspection.items.forEach((it) => {
              if (it.previousPageDimension) next[it.pageNumber] = it.previousPageDimension;
            });
            return next;
          });
          setOcrBlocks((prev) => [
            ...prev.filter((b) => !revertPageSet.has(b.pageNumber)),
            ...inspection.items.flatMap((it) => it.previousOcrBlocks),
          ]);
          setOcrPageMeta((prev) => {
            const next = { ...prev };
            inspection.items.forEach((it) => {
              if (it.previousOcrPageMeta) next[it.pageNumber] = it.previousOcrPageMeta;
              else delete next[it.pageNumber];
            });
            return next;
          });
          setDetectedLinesByPage((prev) => {
            const next = { ...prev };
            inspection.items.forEach((it) => {
              next[it.pageNumber] = it.previousDetectedLines;
            });
            return next;
          });
        }

        setSearchMatches([]);
        const skipEagerPdfJs = pageRenderCache.isPdfiumAvailable();
        if (skipEagerPdfJs) {
          releaseLazyPdfJsDocForTab(tabId, { destroyInCache: true });
        }
        const nextDoc = skipEagerPdfJs
          ? null
          : await pageRenderCache.getOrLoadTabPdfDoc(tabId, nextBytes);
        await pageRenderCache.applyStructuralCacheTransform(
          tabId,
          { kind: 'deskew', pages: sortedRevertedPages },
          'forward'
        );
        const nextRev = pageRenderCache.getTabRevision(tabId);
        if (skipEagerPdfJs) {
          await pageRenderCache.registerPdfiumDocument({
            docKey: tabId,
            revision: nextRev,
            filePath: null,
            bytes: nextBytes,
            useDiskPath: false,
          });
        }
        clearBlueprintSheetMetaCache(tabId);
        clearPageDataHubRevision(tabId, nextRev);
        invalidateDocSnapTargets(tabId);
        const freshDims = await readFreshPageDimensionsFromDoc(
          nextDoc,
          sortedRevertedPages,
          nextBytes
        );
        if (Object.keys(freshDims).length > 0) {
          setPageDimensions((prev) => ({ ...prev, ...freshDims }));
        }
        pdfDocForBytesRef.current = nextBytes;
        pdfBytesRef.current = nextBytes;
        setPdfDoc(nextDoc);
        setPdfDocRevision(nextRev);
        setPdfBytes(nextBytes);
        void savePersistedTabBinary(tabId, originalRawPdfBytes || nextBytes, nextBytes);
      });

      setDeskewDiagnosticsByTab((prev) => {
        const existingTab = prev[tabId] || {};
        const nextTab = { ...existingTab };
        const now = Date.now();
        for (const pNum of revertedPages) {
          const existing = nextTab[pNum];
          if (!existing) continue;
          nextTab[pNum] = {
            ...existing,
            appliedAngleDeg: 0,
            postLineAngleDeg: null,
            postTextAngleDeg: null,
            outcome: 'reverted',
            reverted: true,
            colorModeApplied: undefined,
            timestamp: now,
          };
        }
        return {
          ...prev,
          [tabId]: nextTab,
        };
      });

      {
        const tabHist = pageTransformHistoryByTabRef.current[tabId];
        if (tabHist) {
          for (const it of inspection.items) {
            const entry = tabHist[it.pageNumber];
            if (entry) {
              tabHist[it.pageNumber] = {
                coarseDeg: (((entry.coarseDeg - it.coarseRotationAppliedDeg) % 360) + 360) % 360,
                manualDeg: entry.manualDeg,
                isDeskewed: false,
                isColorCleaned: it.colorCleaned ? false : entry.isColorCleaned,
              };
            }
          }
          setPageTransformRevision((n) => n + 1);
        }
      }

      setDeskewBatchSummaryByTab((prev) => {
        const cur = prev[tabId];
        if (!cur) return prev;
        return {
          ...prev,
          [tabId]: {
            ...cur,
            revertedCount: revertedSet.size,
            straightenedCount: 0,
          },
        };
      });

      setStraightenInspectionByTab((prev) => ({ ...prev, [tabId]: null }));
      showToast(`Reverted straightening on all ${revertedPages.length} page(s).`);
    } catch (err) {
      rollbackStructuralUndoPoint(tabId, pushedUndoHolder.blobKey);
      console.error('Revert all straightening failed:', err);
      showToast('Could not revert straightening.');
    } finally {
      setIsRevertingStraighten(false);
    }
  }, [
    activeDocTabId,
    activePageQueueIdRef,
    annotationsRef,
    cancelOcrJobForTab,
    currentPageRef,
    detectedLinesByPageRef,
    importedPageGroupsRef,
    isRevertingStraighten,
    ocrBlocksRef,
    ocrPageMetaRef,
    originalRawPdfBytes,
    pageDimensionsRef,
    pageQueuesRef,
    pageTransformHistoryByTabRef,
    pdfBytesRef,
    pdfDocForBytesRef,
    pushStructuralUndoPoint,
    rollbackStructuralUndoPoint,
    runWithDeskewPdfLock,
    setAnnotations,
    setDetectedLinesByPage,
    setOcrBlocks,
    setOcrPageMeta,
    setPageDimensions,
    setPageTransformRevision,
    setPdfBytes,
    setPdfDoc,
    setPdfDocRevision,
    setSearchMatches,
    setStraightenInspectionByTab,
    showToast,
    straightenInspectionByTab,
  ]);

  // Rotate via Modal AND transform overlays on all affected pages
  const handleApplyRotateModal = async (
    angle: number,
    scope: 'current' | 'all' | 'custom',
    customRange: string
  ) => {
    if (!pdfBytes) return;
    const targetPages =
      scope === 'current'
        ? [currentPage]
        : scope === 'all'
        ? Array.from({ length: numPages }, (_, i) => i + 1)
        : parsePageRange(customRange, numPages);

    if (targetPages.length === 0) {
      showToast('No valid pages matched that range.');
      return;
    }

    const ok = await rotatePagesInternal(targetPages, angle);
    if (ok) {
      setRotateModalOpen(false);
    }
  };

  // Manual Fix Scan runner (orientation -> deskew -> color cleanup -> standalone detect lines -> OCR) for selected pages
  const handleRunFixScan = async (params: {
    pages: number[];
    runOrientation: boolean;
    runDeskew: boolean;
    runColorClean: boolean;
    colorMode: ScanColorMode;
    runDetectLines: boolean;
    runOcr: boolean;
    ocrSpeedMode: OcrSpeedMode;
  }) => {
    if (!pdfBytes || !activeDocTabId) return;
    const targetTabId = activeDocTabId;
    const targetPages = Array.from(new Set(params.pages)).sort((a, b) => a - b);
    if (targetPages.length === 0) {
      showToast('No valid pages selected.');
      return;
    }
    const effectiveColorMode: ScanColorMode = params.runColorClean ? params.colorMode : 'none';
    if (
      !params.runOrientation &&
      !params.runDeskew &&
      effectiveColorMode === 'none' &&
      !params.runDetectLines &&
      !params.runOcr
    ) {
      showToast('Select at least one step to run.');
      return;
    }
    if (deskewJobAbortRefs.current[targetTabId] || deskewJobsByTab[targetTabId]) {
      showToast('Scan geometry fix is already running for this document.');
      return;
    }
    if (params.runOcr && ocrJobsByTab[targetTabId]) {
      showToast('OCR is already running in the background for this document.');
      return;
    }

    setFixScanModalOpen(false);
    let latestBytes = pdfBytesRef.current ?? pdfBytes;

    if (params.runOrientation || params.runDeskew || effectiveColorMode !== 'none') {
      const res = await estimateAndStraightenPages(targetPages, {
        detectCoarseFirst: params.runOrientation,
        skipFineDeskew: !params.runDeskew,
        colorMode: effectiveColorMode,
      });
      if (!res || res.cancelled) return;
      if (!docTabsRef.current.some((t) => t.id === targetTabId)) return;
      latestBytes = res.workingBytes;
    }

    if (params.runDetectLines && !params.runDeskew) {
      if (!docTabsRef.current.some((t) => t.id === targetTabId)) return;
      setIsBusy(true);
      let tempLoadingTask: ReturnType<typeof createPdfJsLoadingTask> | null = null;
      try {
        let docForLines =
          !params.runOrientation
            ? pdfDoc ?? (await ensurePdfJsDoc(targetTabId, 'scan-fix-detect-lines'))
            : null;
        if (params.runOrientation || !docForLines) {
          tempLoadingTask = createPdfJsLoadingTask(latestBytes);
          docForLines = await tempLoadingTask.promise;
        }
        let totalDetected = 0;
        let processedPages = 0;
        for (const pageNum of targetPages) {
          if (pageNum < 1 || pageNum > docForLines.numPages) continue;
          const page = await docForLines.getPage(pageNum);
          const lines = await getOcrGeometryEngine().detectLines({
            docKey: targetTabId,
            page,
            force: true,
          });
          handleDetectedRasterLines(pageNum, lines);
          totalDetected += lines.length;
          processedPages += 1;
        }
        showToast(
          `Detected ${totalDetected} line(s) across ${processedPages} page${
            processedPages === 1 ? '' : 's'
          }.`
        );
      } catch (err) {
        console.error('Line detection failed:', err);
        showToast('Could not detect raster lines on selected pages.');
      } finally {
        if (tempLoadingTask) {
          void tempLoadingTask.destroy().catch(() => {});
        }
        setIsBusy(false);
      }
    }

    if (params.runOcr) {
      if (!docTabsRef.current.some((t) => t.id === targetTabId)) return;
      void startBackgroundOcrJob(targetTabId, targetPages, params.ocrSpeedMode, latestBytes);
    }
  };

  // Selective Fix Scan revert (rotation / deskew / color clean / OCR / detected lines) for all or selected pages
  const handleRevertScanFix = async (params: {
    pages: number[];
    revertRotation: boolean;
    revertDeskew: boolean;
    revertColorClean: boolean;
    revertOcr: boolean;
    revertDetectedLines: boolean;
  }) => {
    if (!pdfBytes || !activeDocTabId) return;
    const targetTabId = activeDocTabId;
    const targetPages = Array.from(new Set(params.pages)).sort((a, b) => a - b);
    if (targetPages.length === 0) {
      showToast('No valid pages selected.');
      return;
    }
    if (
      !params.revertRotation &&
      !params.revertDeskew &&
      !params.revertColorClean &&
      !params.revertOcr &&
      !params.revertDetectedLines
    ) {
      showToast('Select at least one change to revert.');
      return;
    }
    if (deskewJobAbortRefs.current[targetTabId] || deskewJobsByTab[targetTabId]) {
      showToast('Wait for active scan deskew to finish before reverting.');
      return;
    }

    const activeTabObj = docTabsRef.current.find((t) => t.id === targetTabId);
    const origBytes = originalRawPdfBytes || activeTabObj?.originalRawPdfBytes;
    const revertRaster = params.revertDeskew || params.revertColorClean;
    const geometryRevertRequested = params.revertRotation || revertRaster;
    if (geometryRevertRequested && !origBytes) {
      showToast('Original PDF snapshot is unavailable for restoring original pages.');
      return;
    }

    cancelOcrJobForTab(targetTabId);
    setFixScanModalOpen(false);
    setIsBusy(true);

    const targetSet = new Set(targetPages);
    const preBytesForUndo = pdfBytesRef.current ?? pdfBytes;
    try {
      let geometryChanged = false;
      let nextBytes = preBytesForUndo;
      const rotationDeltaByPage: Record<number, number> = {};

      if (geometryRevertRequested && origBytes) {
        getOcrGeometryEngine().clearDocCache(targetTabId);
        await runWithDeskewPdfLock(targetTabId, async () => {
          const curBytes = pdfBytesRef.current ?? pdfBytes;
          if (!curBytes) return;
          const tabHist = (pageTransformHistoryByTabRef.current[targetTabId] ??= {});
          const tabDiag = deskewDiagnosticsByTab[targetTabId] || {};

          if (params.revertRotation && revertRaster) {
            nextBytes = await restorePdfPagesFromSnapshot(curBytes, origBytes, targetPages);
            geometryChanged = true;
            for (const p of targetPages) {
              const histEntry = tabHist[p];
              const diagEntry = tabDiag[p];
              const coarseDeg =
                histEntry?.coarseDeg ??
                (diagEntry && !diagEntry.reverted ? diagEntry.coarseRotationAppliedDeg : 0);
              const manualDeg = histEntry?.manualDeg ?? 0;
              const totalRot = (((coarseDeg + manualDeg) % 360) + 360) % 360;
              if (totalRot !== 0) {
                rotationDeltaByPage[p] = (360 - totalRot) % 360;
              }
              tabHist[p] = {
                coarseDeg: 0,
                manualDeg: 0,
                isDeskewed: false,
                isColorCleaned: false,
              };
            }
          } else if (revertRaster && !params.revertRotation) {
            nextBytes = await restorePdfPagesFromSnapshot(curBytes, origBytes, targetPages);
            geometryChanged = true;
            const pagesByRot: Record<number, number[]> = {};
            for (const p of targetPages) {
              const histEntry = tabHist[p];
              const diagEntry = tabDiag[p];
              const coarseDeg =
                histEntry?.coarseDeg ??
                (diagEntry && !diagEntry.reverted ? diagEntry.coarseRotationAppliedDeg : 0);
              const manualDeg = histEntry?.manualDeg ?? 0;
              const totalRot = (((coarseDeg + manualDeg) % 360) + 360) % 360;
              if (totalRot !== 0) {
                (pagesByRot[totalRot] ??= []).push(p);
              }
              tabHist[p] = {
                coarseDeg,
                manualDeg,
                isDeskewed: false,
                isColorCleaned: false,
              };
            }
            for (const [rotStr, rotPages] of Object.entries(pagesByRot)) {
              const rot = Number(rotStr);
              if (rot !== 0 && rotPages.length > 0) {
                nextBytes = await rotatePdfPages(nextBytes, rotPages, rot);
              }
            }
          } else if (params.revertRotation && !revertRaster) {
            const restoreRawPages: number[] = [];
            const rotateBackByAngle: Record<number, number[]> = {};
            for (const p of targetPages) {
              const histEntry = tabHist[p];
              const diagEntry = tabDiag[p];
              const coarseDeg =
                histEntry?.coarseDeg ??
                (diagEntry && !diagEntry.reverted ? diagEntry.coarseRotationAppliedDeg : 0);
              const manualDeg = histEntry?.manualDeg ?? 0;
              const isDeskewed =
                histEntry?.isDeskewed ??
                Boolean(diagEntry && diagEntry.outcome === 'straightened' && !diagEntry.reverted);
              const isColorCleaned =
                histEntry?.isColorCleaned ?? Boolean(diagEntry?.colorModeApplied);
              const totalRot = (((coarseDeg + manualDeg) % 360) + 360) % 360;
              if (totalRot === 0) continue;
              const revAngle = (360 - totalRot) % 360;
              rotationDeltaByPage[p] = revAngle;
              if (!isDeskewed && !isColorCleaned) {
                restoreRawPages.push(p);
              } else {
                (rotateBackByAngle[revAngle] ??= []).push(p);
              }
              tabHist[p] = { coarseDeg: 0, manualDeg: 0, isDeskewed, isColorCleaned };
            }
            if (restoreRawPages.length > 0) {
              nextBytes = await restorePdfPagesFromSnapshot(curBytes, origBytes, restoreRawPages);
              geometryChanged = true;
            }
            for (const [revStr, revPages] of Object.entries(rotateBackByAngle)) {
              const revAngle = Number(revStr);
              if (revAngle !== 0 && revPages.length > 0) {
                nextBytes = await rotatePdfPages(nextBytes, revPages, revAngle);
                geometryChanged = true;
              }
            }
          }
        });
      }

      if (geometryChanged) {
        if (preBytesForUndo) {
          await pushStructuralUndoPoint({
            tabId: targetTabId,
            label: 'Revert Scan Fix',
            preBytes: preBytesForUndo,
            cacheOp: { kind: 'deskew', pages: [...targetPages] },
            preAnnotations: annotationsRef.current,
            prePageQueues: pageQueuesRef.current,
            preActiveQueueId: activePageQueueIdRef.current,
            focusPage: targetPages[0] ?? currentPageRef.current,
            prePageDimensions: pageDimensionsRef.current,
            preImportedPageGroups: importedPageGroupsRef.current,
            preOcrBlocks: ocrBlocksRef.current,
            preOcrPageMeta: ocrPageMetaRef.current,
            preDetectedLinesByPage: detectedLinesByPageRef.current,
          });
        }
        let nextAnnots = annotationsRef.current;
        for (const [pStr, revAngle] of Object.entries(rotationDeltaByPage)) {
          const p = Number(pStr);
          if (revAngle !== 0) {
            nextAnnots = rotateAnnotationsForPages(nextAnnots, [p], revAngle, {
              recalculateMeasureText: measureSettings.recalculateOnRotate,
              defaultMeasureSettings: measureSettings,
              pageDimensions,
            });
          }
        }
        setAnnotations(nextAnnots);
        setPageDimensions((prev) => {
          const nextDims = { ...prev };
          for (const [pStr, revAngle] of Object.entries(rotationDeltaByPage)) {
            const p = Number(pStr);
            const existing = nextDims[p];
            if (!existing) continue;
            const swapsAxes = revAngle === 90 || revAngle === 270;
            nextDims[p] = {
              ...existing,
              width: swapsAxes ? existing.height : existing.width,
              height: swapsAxes ? existing.width : existing.height,
              rotation: (((existing.rotation + revAngle) % 360) + 360) % 360,
            };
          }
          return nextDims;
        });
        setDetectedLinesByPage((prev) => {
          const copy = { ...prev };
          targetPages.forEach((p) => delete copy[p]);
          return copy;
        });
        setSearchMatches([]);
        const skipEagerPdfJs = pageRenderCache.isPdfiumAvailable();
        if (skipEagerPdfJs) {
          releaseLazyPdfJsDocForTab(targetTabId, { destroyInCache: true });
        }
        const nextDoc = skipEagerPdfJs
          ? null
          : await pageRenderCache.getOrLoadTabPdfDoc(targetTabId, nextBytes);
        await pageRenderCache.applyStructuralCacheTransform(
          targetTabId,
          { kind: 'deskew', pages: [...targetPages] },
          'forward'
        );
        const nextRev = pageRenderCache.getTabRevision(targetTabId);
        if (skipEagerPdfJs) {
          await pageRenderCache.registerPdfiumDocument({
            docKey: targetTabId,
            revision: nextRev,
            filePath: null,
            bytes: nextBytes,
            useDiskPath: false,
          });
        }
        clearBlueprintSheetMetaCache(targetTabId);
        clearPageDataHubRevision(targetTabId, nextRev);
        invalidateDocSnapTargets(targetTabId);
        const freshDims = await readFreshPageDimensionsFromDoc(nextDoc, targetPages, nextBytes);
        if (Object.keys(freshDims).length > 0) {
          setPageDimensions((prev) => ({ ...prev, ...freshDims }));
        }
        pdfDocForBytesRef.current = nextBytes;
        pdfBytesRef.current = nextBytes;
        setPdfDoc(nextDoc);
        setPdfDocRevision(nextRev);
        setPdfBytes(nextBytes);
        void savePersistedTabBinary(targetTabId, origBytes || nextBytes, nextBytes);
        setStraightenInspectionByTab((prev) => {
          const cur = prev[targetTabId];
          if (!cur) return prev;
          const remaining = cur.items.filter((it) => !targetSet.has(it.pageNumber));
          if (remaining.length === 0) {
            return { ...prev, [targetTabId]: null };
          }
          return {
            ...prev,
            [targetTabId]: {
              ...cur,
              items: remaining,
              activeIndex: Math.min(cur.activeIndex, remaining.length - 1),
            },
          };
        });
        setDeskewDiagnosticsByTab((prev) => {
          const existingTab = prev[targetTabId];
          if (!existingTab) return prev;
          const nextTab = { ...existingTab };
          for (const p of targetPages) {
            const d = nextTab[p];
            if (!d) continue;
            nextTab[p] = {
              ...d,
              coarseRotationAppliedDeg: params.revertRotation ? 0 : d.coarseRotationAppliedDeg,
              appliedAngleDeg: revertRaster ? 0 : d.appliedAngleDeg,
              postLineAngleDeg: null,
              postTextAngleDeg: null,
              outcome: revertRaster ? 'reverted' : d.outcome,
              reverted: revertRaster ? true : d.reverted,
              colorModeApplied: revertRaster ? undefined : d.colorModeApplied,
              timestamp: Date.now(),
            };
          }
          return { ...prev, [targetTabId]: nextTab };
        });
        setPageTransformRevision((n) => n + 1);
      }

      const clearOcr = params.revertOcr || geometryChanged;
      const clearLines = params.revertDetectedLines || geometryChanged;

      if (clearLines && !geometryChanged) {
        setDetectedLinesByPage((prev) => {
          const copy = { ...prev };
          targetPages.forEach((p) => delete copy[p]);
          return copy;
        });
      }

      if (clearOcr) {
        setOcrBlocks((prev) => prev.filter((b) => !targetSet.has(b.pageNumber)));
        setOcrDiagnosticsByTab((prev) => {
          const curTab = prev[targetTabId];
          if (!curTab) return prev;
          const nextTab = { ...curTab };
          targetPages.forEach((p) => delete nextTab[p]);
          return { ...prev, [targetTabId]: nextTab };
        });
        setPrevOcrDiagnosticsByTab((prev) => {
          const curTab = prev[targetTabId];
          if (!curTab) return prev;
          const nextTab = { ...curTab };
          targetPages.forEach((p) => delete nextTab[p]);
          return { ...prev, [targetTabId]: nextTab };
        });
      }

      if (clearOcr || clearLines) {
        setOcrPageMeta((prev) => {
          const copy = { ...prev };
          targetPages.forEach((p) => {
            const cur = copy[p];
            if (!cur) return;
            const keepOcr = !clearOcr && Boolean(cur.ocrCompleted);
            const keepLines = !clearLines && Boolean(cur.lineDetectCompleted);
            if (!keepOcr && !keepLines) {
              delete copy[p];
            } else {
              copy[p] = {
                ...cur,
                pageNumber: p,
                ocrCompleted: keepOcr,
                ocrSpeedMode: keepOcr ? cur.ocrSpeedMode : undefined,
                ocrCompletedAt: keepOcr ? cur.ocrCompletedAt : undefined,
                lineDetectCompleted: keepLines,
                lineDetectAutoSkipped: keepLines ? cur.lineDetectAutoSkipped : undefined,
                lineDetectCompletedAt: keepLines ? cur.lineDetectCompletedAt : undefined,
              };
            }
          });
          return copy;
        });

        if (!geometryChanged) {
          setDocTabs((prevTabs) =>
            prevTabs.map((t) => {
              if (t.id !== targetTabId) return t;
              const nextMeta = { ...(t.ocrPageMeta || {}) };
              targetPages.forEach((p) => {
                const cur = nextMeta[p];
                if (!cur) return;
                const keepOcr = !clearOcr && Boolean(cur.ocrCompleted);
                const keepLines = !clearLines && Boolean(cur.lineDetectCompleted);
                if (!keepOcr && !keepLines) {
                  delete nextMeta[p];
                } else {
                  nextMeta[p] = {
                    ...cur,
                    pageNumber: p,
                    ocrCompleted: keepOcr,
                    ocrSpeedMode: keepOcr ? cur.ocrSpeedMode : undefined,
                    ocrCompletedAt: keepOcr ? cur.ocrCompletedAt : undefined,
                    lineDetectCompleted: keepLines,
                    lineDetectAutoSkipped: keepLines ? cur.lineDetectAutoSkipped : undefined,
                    lineDetectCompletedAt: keepLines ? cur.lineDetectCompletedAt : undefined,
                  };
                }
              });
              const nextDetectedLines = clearLines
                ? (() => {
                    const copy = { ...(t.detectedLinesByPage || {}) };
                    targetPages.forEach((p) => delete copy[p]);
                    return copy;
                  })()
                : t.detectedLinesByPage;
              const updatedTab: PdfDocumentTab = {
                ...t,
                ocrBlocks: clearOcr
                  ? (t.ocrBlocks || []).filter((b) => !targetSet.has(b.pageNumber))
                  : t.ocrBlocks,
                detectedLinesByPage: nextDetectedLines,
                ocrPageMeta: nextMeta,
                updatedAt: Date.now(),
              };
              void savePersistedTabState(extractTabStateForStorage(updatedTab));
              return updatedTab;
            })
          );
        }
      }

      const labels: string[] = [];
      if (params.revertRotation) labels.push('rotation');
      if (params.revertDeskew) labels.push('deskew');
      if (params.revertColorClean) labels.push('color clean');
      if (params.revertOcr) labels.push('OCR');
      if (params.revertDetectedLines) labels.push('detected lines');
      showToast(`Reverted ${labels.join(', ')} on ${targetPages.length} page(s).`);
    } catch (err) {
      console.error('Revert scan fix failed:', err);
      showToast('Could not revert selected scan changes.');
    } finally {
      setIsBusy(false);
    }
  };

  return {
    deskewDiagnosticsByTab,
    setDeskewDiagnosticsByTab,
    deskewBatchSummaryByTab,
    setDeskewBatchSummaryByTab,
    isRevertingStraighten,
    rotationActivityStatus,
    cancelDeskewJobForTab,
    runWithDeskewPdfLock,
    rotatePagesInternal,
    handleRotateCurrent,
    handleRevertAutoRotate,
    estimateAndStraightenPages,
    handleToggleKeepAllWhenDone,
    handleCycleStraightenPage,
    handleKeepStraighten,
    handleKeepAllStraighten,
    handleRevertStraighten,
    handleRevertAllStraighten,
    handleApplyRotateModal,
    handleRunFixScan,
    handleRevertScanFix,
  };
}
