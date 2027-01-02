import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type {
  DeskewJobState,
  DistanceScale,
  DocumentViewMode,
  MeasureSettings,
  PageDimension,
  PageQueue,
  PdfAnnotation,
  PdfDocumentTab,
  PrintCustomPaperSize,
  PrintHistoryEntry,
  PrintMarginSidesIn,
  PrintSettings,
} from '../types/pdf';
import {
  getDefaultPrintSettingsForMode,
  loadLastUsedPrintSettings,
  loadPrintDefaults,
  saveLastUsedPrintSettings,
} from '../utils/settingsPersistence';
import { extractTabStateForStorage } from '../utils/workspacePersistence';
import { formatPageRange, normalizeQueuePages } from '../utils/pageQueues';
import { getCachedBlueprintSheetMeta } from '../utils/blueprintSheetIndex';
import {
  applyHighContrastBlackAndWhitePass,
  applyPrintSubsetAndReverse,
  computeEffectiveScalePct,
  computeLargestRangePageSizeIn,
  computePagePlacementOffsetIn,
  computeTileGrid,
  computeUniformFitScalePct,
  detectInkBoundingBoxNorm,
  filterAnnotationsForPrintWhat,
  getPaperSpecById,
  resolveEffectivePagePlacement,
  resolvePageEffectiveScalePct,
  resolveSheetDimensionsForPageIn,
  type NormRect,
} from '../components/PrintStudioModal';
import { drawAnnotationsOnThumbnailCanvas } from '../utils/thumbnailAnnotations';
import { getDesktopBridge, type DesktopNativePrintResult } from '../utils/desktopBridge';
import { buildNativePrintPdfBytes } from '../utils/nativePrintPdf';
import { pageRenderCache } from '../utils/pageRenderCache';
import { ensurePdfJsDoc, hasActiveDocument } from '../utils/pdfJsLazyLoader';
import {
  DEFAULT_PRINTABLE_MARGIN_IN,
  normalizePrintMarginSidesIn,
} from '../utils/printMarginSettings';
import { canUseDesktopPdfiumForPrint } from '../utils/printPdfiumRender';
import { savePersistedTabState, type TabScopedUiState } from '../utils/appHelpers';

type PrintProgressStage = 'preparing' | 'waiting-printer' | 'spooling';

interface NativePrintProgressPayload {
  current?: number;
  total?: number;
  stage?: PrintProgressStage;
}

async function subscribeToNativePrintProgress(
  onProgress: (payload: NativePrintProgressPayload) => void
): Promise<(() => void) | null> {
  const handleEvent = (
    event: { payload?: NativePrintProgressPayload } | NativePrintProgressPayload
  ) => {
    const payload =
      event && typeof event === 'object' && 'payload' in event && event.payload
        ? event.payload
        : (event as NativePrintProgressPayload | undefined);
    if (payload && typeof payload === 'object') {
      onProgress(payload);
    }
  };

  try {
    const eventPkg = '@tauri-apps/api/event';
    const eventMod = (await import(/* @vite-ignore */ eventPkg)) as {
      listen?: (
        event: string,
        handler: (evt: { payload: NativePrintProgressPayload }) => void
      ) => Promise<() => void>;
    };
    if (typeof eventMod?.listen === 'function') {
      return await eventMod.listen('hezpdf://print-progress', handleEvent);
    }
  } catch {
    // Browser mode or @tauri-apps/api/event unavailable
  }

  try {
    const tauriGlobal = (
      window as unknown as {
        __TAURI__?: {
          event?: {
            listen?: (
              event: string,
              handler: (evt: { payload: NativePrintProgressPayload }) => void
            ) => Promise<() => void>;
          };
        };
      }
    ).__TAURI__;
    if (typeof tauriGlobal?.event?.listen === 'function') {
      return await tauriGlobal.event.listen('hezpdf://print-progress', handleEvent);
    }
  } catch {
    // Fall through to Tauri v2 raw IPC fallback
  }

  try {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__?: {
          invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
          transformCallback?: (
            callback: (payload: unknown) => void,
            once?: boolean
          ) => number;
          unregisterCallback?: (id: number) => void;
        };
      }
    ).__TAURI_INTERNALS__;
    if (
      typeof internals?.invoke === 'function' &&
      typeof internals?.transformCallback === 'function'
    ) {
      const handlerId = internals.transformCallback((evt) => {
        handleEvent(evt as { payload?: NativePrintProgressPayload });
      }, false);
      const eventId = await internals.invoke<number>('plugin:event|listen', {
        event: 'hezpdf://print-progress',
        target: { kind: 'Any' },
        handler: handlerId,
      });
      return () => {
        try {
          internals.unregisterCallback?.(handlerId);
        } catch {
          // ignore
        }
        void internals
          .invoke?.('plugin:event|unlisten', {
            event: 'hezpdf://print-progress',
            eventId,
          })
          .catch(() => undefined);
      };
    }
  } catch {
    // Non-Tauri environment
  }

  return null;
}

export interface UsePrintStudioParams {
  printModalOpen: boolean;
  setPrintModalOpen: (open: boolean) => void;
  setPrintModalOpenForTab: (tabId: string | null | undefined, open: boolean) => void;
  activeDocTabId: string | null;
  activeDocTabIdRef: React.MutableRefObject<string | null>;
  tabUiByTabId: Record<string, TabScopedUiState>;
  pdfDoc: PDFDocumentProxy | null;
  pdfBytes: Uint8Array | null;
  fileName: string;
  numPages: number;
  currentPage: number;
  isBusy: boolean;
  deskewJobsByTab: Record<string, DeskewJobState>;
  pageQueues: PageQueue[];
  activePageQueueId: string | null;
  annotations: PdfAnnotation[];
  measureSettings: MeasureSettings;
  distanceScale: DistanceScale;
  virtualWindowRef: React.MutableRefObject<{ start: number; end: number }>;
  viewModeRef: React.MutableRefObject<DocumentViewMode>;
  pdfDocRevisionRef: React.MutableRefObject<number>;
  printHistoryRef: React.MutableRefObject<PrintHistoryEntry[]>;
  setPrintHistory: React.Dispatch<React.SetStateAction<PrintHistoryEntry[]>>;
  setDocTabs: React.Dispatch<React.SetStateAction<PdfDocumentTab[]>>;
  pageDimensions?: Record<number, PageDimension>;
  bgSanitizePromisesRef?: React.MutableRefObject<Record<string, Promise<Uint8Array | null>>>;
  ensureTabBytesSyncedFromRust?: (tabId: string | null) => Promise<Uint8Array | null>;
  awaitTabSanitizationIfPending: (
    tabId: string | null,
    actionLabel: string
  ) => Promise<Uint8Array | null>;
  showToast: (msg: string, action?: { label: string; onClick: () => void } | null) => void;
}

export function usePrintStudio({
  printModalOpen,
  setPrintModalOpen,
  setPrintModalOpenForTab,
  activeDocTabId,
  activeDocTabIdRef,
  tabUiByTabId,
  pdfDoc,
  pdfBytes,
  fileName,
  numPages,
  currentPage,
  isBusy,
  deskewJobsByTab,
  pageQueues,
  activePageQueueId,
  annotations,
  measureSettings,
  distanceScale,
  virtualWindowRef,
  viewModeRef,
  pdfDocRevisionRef,
  printHistoryRef,
  setPrintHistory,
  setDocTabs,
  pageDimensions,
  bgSanitizePromisesRef,
  ensureTabBytesSyncedFromRust,
  awaitTabSanitizationIfPending,
  showToast,
}: UsePrintStudioParams) {
  const isPrintModalVisibleOnActiveTab = Boolean(
    printModalOpen &&
      hasActiveDocument({
        pdfDoc,
        numPages,
        tabId: activeDocTabId,
        revision: pdfDocRevisionRef.current,
      }) &&
      numPages > 0
  );
  const isPrintModalVisibleOnActiveTabRef = useRef<boolean>(false);
  isPrintModalVisibleOnActiveTabRef.current = isPrintModalVisibleOnActiveTab;

  const [printProgress, setPrintProgress] = useState<{
    current: number;
    total: number;
    stage?: PrintProgressStage;
  } | null>(null);
  const [isRenderingExactPrint, setIsRenderingExactPrint] = useState<boolean>(false);
  const [isCancellingPrint, setIsCancellingPrint] = useState<boolean>(false);
  const printAbortControllerRef = useRef<AbortController | null>(null);
  const printSettingsByTabRef = useRef<Record<string, PrintSettings>>({});
  const [activePrintSettings, setActivePrintSettings] = useState<PrintSettings>(() =>
    getDefaultPrintSettingsForMode('default')
  );

  useEffect(() => {
    return () => {
      printAbortControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    getDesktopBridge()?.setWindowCloseDisabled?.(isPrintModalVisibleOnActiveTab);
  }, [isPrintModalVisibleOnActiveTab]);

  useEffect(() => {
    return () => {
      getDesktopBridge()?.setWindowCloseDisabled?.(false);
    };
  }, []);

  const prevPrintActiveTabIdRef = useRef<string | null>(activeDocTabId);
  useEffect(() => {
    if (prevPrintActiveTabIdRef.current !== activeDocTabId) {
      prevPrintActiveTabIdRef.current = activeDocTabId;
      printAbortControllerRef.current?.abort();
      if (activeDocTabId && tabUiByTabId[activeDocTabId]?.printModalOpen) {
        const savedForTab = printSettingsByTabRef.current[activeDocTabId];
        if (savedForTab) {
          setActivePrintSettings({ ...savedForTab });
        }
      }
    }
  }, [activeDocTabId, tabUiByTabId]);

  const resolveInitialPrintSettingsForTab = (tabId: string): PrintSettings => {
    const existing = printSettingsByTabRef.current[tabId];
    if (existing) {
      return { ...existing };
    }
    const mode = viewModeRef.current;
    const loaded = loadPrintDefaults(mode);
    const fallbackLastUsedPrinter = !loaded.printerName?.trim()
      ? loadLastUsedPrintSettings(mode)?.printerName?.trim() || undefined
      : undefined;
    const nonEmptyQueues = pageQueues.filter((q) => q.pages.length > 0);
    const preferredQueueId =
      activePageQueueId && nonEmptyQueues.some((q) => q.id === activePageQueueId)
        ? activePageQueueId
        : nonEmptyQueues[0]?.id ?? '';
    const clampedCurrent = Math.min(Math.max(1, currentPage), Math.max(1, numPages));
    return {
      ...loaded,
      ...(fallbackLastUsedPrinter ? { printerName: fallbackLastUsedPrinter } : {}),
      selectedQueueId:
        loaded.selectedQueueId && nonEmptyQueues.some((q) => q.id === loaded.selectedQueueId)
          ? loaded.selectedQueueId
          : preferredQueueId,
      customRange: loaded.customRange?.trim() ? loaded.customRange : String(clampedCurrent),
    };
  };

  const handleChangePrintSettings = useCallback(
    (next: PrintSettings) => {
      setActivePrintSettings(next);
      if (activeDocTabId) {
        printSettingsByTabRef.current[activeDocTabId] = next;
      }
    },
    [activeDocTabId]
  );

  // Open Print Studio modal (routes both top-bar Print button and Ctrl+P through HTML-iframe canvas print)
  const handlePrintPdf = () => {
    if (
      !hasActiveDocument({
        pdfDoc,
        numPages,
        tabId: activeDocTabId,
        revision: pdfDocRevisionRef.current,
      }) ||
      !activeDocTabId ||
      isBusy ||
      isRenderingExactPrint ||
      Boolean(deskewJobsByTab[activeDocTabId])
    ) {
      return;
    }
    const initial = resolveInitialPrintSettingsForTab(activeDocTabId);
    printSettingsByTabRef.current[activeDocTabId] = initial;
    setActivePrintSettings(initial);
    setPrintModalOpen(true);
  };

  const handleCancelHtmlPrint = useCallback(() => {
    if (printAbortControllerRef.current) {
      setIsCancellingPrint(true);
      printAbortControllerRef.current.abort();
    }
    void getDesktopBridge()?.cancelPrintPdfNative?.();
  }, []);

  // Universal memory-safe HTML-iframe canvas print pipeline (always opens native OS Print dialog, even when browser is set to "Download PDFs")
  const handleExecuteHtmlPrint = async ({
    pages,
    settings,
    customPaperSizes,
    marginsIn,
    marginSource,
  }: {
    pages: number[];
    settings: PrintSettings;
    customPaperSizes: PrintCustomPaperSize[];
    marginsIn?: PrintMarginSidesIn;
    marginSource?: 'printer' | 'custom';
  }) => {
    if ((!pdfBytes && numPages <= 0) || !activeDocTabId || isRenderingExactPrint) return;
    const printTargetTabId = activeDocTabId;
    const desktop = getDesktopBridge();
    const isNativeDesktopPrint = Boolean(desktop?.printPdfNative && settings.printerName);
    const isNativeVectorPrint =
      isNativeDesktopPrint && !settings.blackAndWhite && !settings.grayscale;
    const hasPendingSanitize = Boolean(bgSanitizePromisesRef?.current[printTargetTabId]);
    const canUseRustPrintFastPath = Boolean(
      isNativeVectorPrint &&
        printTargetTabId &&
        !hasPendingSanitize &&
        pageRenderCache.isPdfiumAvailable() &&
        desktop?.structuralExtractDoc
    );
    const canUsePdfiumForFitToContent = canUseDesktopPdfiumForPrint(
      printTargetTabId,
      pdfDocRevisionRef.current
    );
    const needsPdfJsDoc =
      !canUseRustPrintFastPath ||
      (Boolean(settings.fitToContent) && !canUsePdfiumForFitToContent);
    const doc = needsPdfJsDoc
      ? pdfDoc ?? (await ensurePdfJsDoc(printTargetTabId, 'print-studio-html-print'))
      : pdfDoc;
    if (needsPdfJsDoc && !doc) return;
    const pageCount = doc?.numPages || numPages;
    if (pageCount <= 0) return;
    const isRegionMode = Boolean(settings.scope === 'region' && settings.printRegion);
    const regionPageScope = settings.regionPageScope ?? 'current';
    const validPages = Array.from(
      new Set(pages.filter((p) => Number.isInteger(p) && p >= 1 && p <= pageCount))
    ).sort((a, b) => a - b);
    const targetPages =
      isRegionMode && settings.printRegion && regionPageScope === 'current'
        ? [Math.min(Math.max(1, settings.printRegion.pageNumber), pageCount)]
        : applyPrintSubsetAndReverse(validPages, settings.subset, settings.reversePages);
    if (targetPages.length === 0) return;

    saveLastUsedPrintSettings(
      viewModeRef.current,
      marginSource === 'printer'
        ? { ...settings, printerMarginIn: DEFAULT_PRINTABLE_MARGIN_IN }
        : settings
    );

    printAbortControllerRef.current?.abort();
    const controller = new AbortController();
    printAbortControllerRef.current = controller;
    const { signal } = controller;

    setIsCancellingPrint(false);
    setIsRenderingExactPrint(true);
    setPrintProgress({ current: 0, total: targetPages.length });

    const createdBlobUrls: string[] = [];
    const revokeAllBlobUrls = () => {
      while (createdBlobUrls.length > 0) {
        const url = createdBlobUrls.pop();
        if (url) {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // ignore revoke errors
          }
        }
      }
    };

    const targetDpi =
      settings.printAsImageDpi === 'auto'
        ? targetPages.length <= 10
          ? 240
          : targetPages.length <= 30
          ? 180
          : 140
        : settings.printAsImageDpi;
    const desiredScale = targetDpi / 72;
    const MAX_SIDE_PX = 4096;
    const MAX_CANVAS_PIXELS = 200_000_000; // safely under Chromium's 268M pixel canvas limit
    const effectiveMarginsIn = normalizePrintMarginSidesIn(
      marginsIn ?? settings.printerMarginIn,
      settings.printerMarginIn
    );
    const pagePlacement = resolveEffectivePagePlacement(settings);
    const isFitScaleMode =
      settings.scaleMode === 'reduce-to-fit' || settings.scaleMode === 'expand-to-fill';
    let firstPageScalePct = computeEffectiveScalePct(settings);

    interface RenderedPrintPageItem {
      blobUrl: string;
      paperWIn: number;
      paperHIn: number;
      scaledDocWIn: number;
      scaledDocHIn: number;
      isTile?: boolean;
      tileLabel?: string;
    }
    const renderedPages: RenderedPrintPageItem[] = [];
    let handedOffToIframe = false;

    const recordPrintHistoryEntry = (
      firstPaperWIn: number,
      firstPaperHIn: number,
      recordedScalePct: number
    ) => {
      const printedAt = Date.now();
      const tabIdAtPrint = activeDocTabId;
      const paperSpec = getPaperSpecById(settings.paperSizeId, customPaperSizes);
      let sourceLabel = 'Print';
      if (settings.scope === 'queue') {
        const matchedQ = pageQueues.find((q) => q.id === settings.selectedQueueId);
        if (matchedQ) {
          const savedSorted = normalizeQueuePages(matchedQ.pages, pageCount);
          const sameAsSaved =
            savedSorted.length === validPages.length &&
            savedSorted.every((p, idx) => p === validPages[idx]);
          sourceLabel = sameAsSaved
            ? `Page Queue: "${matchedQ.name}"`
            : `Page Queue: "${matchedQ.name}" (modified)`;
        } else {
          sourceLabel = 'Page Queue';
        }
      } else if (settings.scope === 'region') {
        if (regionPageScope === 'queue') {
          const rq = pageQueues.find(
            (q) => q.id === (settings.regionQueueId || settings.selectedQueueId)
          );
          sourceLabel = rq ? `Print region · Queue "${rq.name}"` : 'Print region';
        } else {
          sourceLabel = 'Print region';
        }
      } else if (settings.scope === 'current') {
        sourceLabel = 'Current page';
      } else if (settings.scope === 'all') {
        sourceLabel = 'All pages';
      } else {
        sourceLabel = 'Custom pages';
      }

      let sheetNumbers: string[] | undefined;
      if (viewModeRef.current === 'blueprint') {
        const metaMap = getCachedBlueprintSheetMeta(tabIdAtPrint, pdfDocRevisionRef.current);
        const collected: string[] = [];
        for (const p of targetPages) {
          const sn = metaMap.get(p)?.sheetNumber;
          if (sn && sn.trim()) collected.push(sn.trim());
        }
        if (collected.length > 0) {
          sheetNumbers = collected;
        }
      }

      const historyEntry: PrintHistoryEntry = {
        id: `ph-${printedAt}-${Math.random().toString(36).slice(2, 7)}`,
        printedAt,
        pages: [...targetPages],
        pageRangeLabel: formatPageRange(targetPages) || targetPages.join(', '),
        ...(sheetNumbers ? { sheetNumbers } : {}),
        sourceLabel,
        paperLabel: paperSpec.shortLabel || paperSpec.label,
        paperWidthIn: Number(firstPaperWIn.toFixed(3)),
        paperHeightIn: Number(firstPaperHIn.toFixed(3)),
        effectiveScalePct: recordedScalePct,
        settings: {
          ...settings,
          printRegion: settings.printRegion ? { ...settings.printRegion } : settings.printRegion,
        },
      };

      const nextHistory = [historyEntry, ...printHistoryRef.current].slice(0, 100);
      printHistoryRef.current = nextHistory;
      if (activeDocTabIdRef.current === tabIdAtPrint) {
        setPrintHistory(nextHistory);
      }
      setDocTabs((prevTabs) =>
        prevTabs.map((t) => {
          if (t.id !== tabIdAtPrint) return t;
          const updatedTab: PdfDocumentTab = {
            ...t,
            printHistory: nextHistory,
            updatedAt: printedAt,
          };
          void savePersistedTabState(extractTabStateForStorage(updatedTab));
          return updatedTab;
        })
      );
    };

    try {
      const resolveFreshWorkingBytes = async (): Promise<Uint8Array | null> => {
        const sanitized = await awaitTabSanitizationIfPending(printTargetTabId, 'printing');
        const synced = ensureTabBytesSyncedFromRust
          ? await ensureTabBytesSyncedFromRust(printTargetTabId)
          : null;
        return synced ?? sanitized;
      };

      // Desktop Direct Native Print path (builds print-ready vector PDF by default; raster PDF when B&W/Grayscale)
      if (desktop?.printPdfNative && settings.printerName) {
        let eagerWorkingBytes: Uint8Array | null = null;
        if (!canUseRustPrintFastPath) {
          eagerWorkingBytes = await resolveFreshWorkingBytes();
          if (!eagerWorkingBytes || signal.aborted) {
            revokeAllBlobUrls();
            return;
          }
        }

        const built = await buildNativePrintPdfBytes({
          pdfDoc: doc,
          workingPdfBytes: eagerWorkingBytes,
          docKey: printTargetTabId,
          docRevision: pdfDocRevisionRef.current,
          hasPendingSanitize,
          pageDimensions,
          getWorkingPdfBytes: resolveFreshWorkingBytes,
          targetPages,
          settings,
          marginsIn: effectiveMarginsIn,
          customPaperSizes,
          annotations,
          measureSettings,
          distanceScale,
          virtualWindow: virtualWindowRef.current,
          signal,
          onProgress: (p) => setPrintProgress(p),
        });

        if (!built || signal.aborted) {
          return;
        }
        if (built.sheetCount === 0) {
          showToast('No pages were available to print.');
          return;
        }

        setPrintProgress({
          current: 0,
          total: built.sheetCount,
          stage: 'waiting-printer',
        });

        let unlistenPrintProgress: (() => void) | null = null;
        const handleAbortNativePrint = () => {
          void desktop.cancelPrintPdfNative?.();
        };
        signal.addEventListener('abort', handleAbortNativePrint, { once: true });

        try {
          unlistenPrintProgress = await subscribeToNativePrintProgress((payload) => {
            if (signal.aborted) return;
            setPrintProgress({
              current: typeof payload.current === 'number' ? payload.current : 0,
              total:
                typeof payload.total === 'number' && payload.total > 0
                  ? payload.total
                  : built.sheetCount,
              stage: payload.stage,
            });
          });

          if (signal.aborted) {
            return;
          }

          let printResult: DesktopNativePrintResult;
          try {
            printResult = await desktop.printPdfNative({
              pdfBytes: built.pdfBytes,
              jobName: fileName || 'Document.pdf',
              printerName: settings.printerName,
              copies: Math.max(1, Math.min(999, Math.round(settings.copies ?? 1))),
              collate: settings.collate ?? true,
              duplex: settings.duplex ?? 'none',
              ...(settings.paperTray ? { paperTray: settings.paperTray } : {}),
              paperWidthIn: Number(built.firstPaperWIn.toFixed(4)),
              paperHeightIn: Number(built.firstPaperHIn.toFixed(4)),
              landscape: built.firstPaperWIn > built.firstPaperHIn,
              choosePaperSourceByPdfSize: Boolean(settings.choosePaperSourceByPdfSize),
              printAsImage: Boolean(settings.printAsImage || settings.blackAndWhite),
              printAsImageDpi: built.resolvedNumericDpi,
              trueBlackScannedText: Boolean(
                settings.trueBlackScannedText && !settings.blackAndWhite && !settings.grayscale
              ),
              trueBlackIncludeBlueprints: Boolean(settings.trueBlackIncludeBlueprints),
            });
          } catch (printErr) {
            const errMsg = printErr instanceof Error ? printErr.message : String(printErr ?? '');
            if (signal.aborted || errMsg.includes('print-cancelled')) {
              return;
            }
            throw printErr;
          }

          if (signal.aborted || printResult?.cancelled) {
            return;
          }
          if (printResult?.dispatched === true) {
            recordPrintHistoryEntry(
              built.firstPaperWIn,
              built.firstPaperHIn,
              built.firstPageScalePct
            );
            setPrintModalOpenForTab(printTargetTabId, false);
            showToast(`Sent to ${settings.printerName}`);
          } else if (printResult?.error && !printResult.error.includes('print-cancelled')) {
            showToast(`Print failed: ${printResult.error}`);
          }
        } finally {
          signal.removeEventListener('abort', handleAbortNativePrint);
          if (unlistenPrintProgress) {
            try {
              unlistenPrintProgress();
            } catch {
              // ignore unlisten errors
            }
          }
        }
        return;
      }

      const freshBytes = await resolveFreshWorkingBytes();
      if (!freshBytes || !doc || signal.aborted) {
        revokeAllBlobUrls();
        return;
      }

      // Pre-scan target pages for largest-page sheet sizing and uniform consistent-scale calculation
      const htmlRangeSamples: Array<{ widthIn: number; heightIn: number }> = [];
      for (let i = 0; i < targetPages.length; i++) {
        if (signal.aborted) break;
        const pNum = targetPages[i];
        let probePage: PDFPageProxy | null = null;
        try {
          probePage = await doc.getPage(pNum);
          if (signal.aborted) break;
          const probeVp = probePage.getViewport({ scale: 1 });
          const baseWIn = Math.max(0.1, probeVp.width / 72);
          const baseHIn = Math.max(0.1, probeVp.height / 72);
          htmlRangeSamples.push({
            widthIn:
              isRegionMode && settings.printRegion
                ? Math.max(0.05, baseWIn * settings.printRegion.width)
                : baseWIn,
            heightIn:
              isRegionMode && settings.printRegion
                ? Math.max(0.05, baseHIn * settings.printRegion.height)
                : baseHIn,
          });
        } finally {
          if (probePage) {
            const win = virtualWindowRef.current;
            if (pNum < win.start || pNum > win.end) {
              try {
                probePage.cleanup();
              } catch {
                // ignore cleanup errors
              }
            }
          }
        }
      }
      if (signal.aborted) {
        revokeAllBlobUrls();
        return;
      }
      const htmlLargestRangePageSizeIn = computeLargestRangePageSizeIn(
        htmlRangeSamples,
        settings.orientation,
        settings.autoRotate
      );
      let htmlUniformFitScalePct: number | null = null;
      if (isFitScaleMode && settings.consistentScaleAcrossPages && targetPages.length > 1) {
        const uniformEntries = htmlRangeSamples.map((sample) => {
          const sheet = resolveSheetDimensionsForPageIn(
            sample.widthIn,
            sample.heightIn,
            settings,
            customPaperSizes,
            htmlLargestRangePageSizeIn
          );
          return {
            docWIn: sample.widthIn,
            docHIn: sample.heightIn,
            paperWIn: sheet.paperWIn,
            paperHIn: sheet.paperHIn,
          };
        });
        htmlUniformFitScalePct = computeUniformFitScalePct(
          uniformEntries,
          effectiveMarginsIn,
          settings.scaleMode === 'reduce-to-fit'
        );
      }

      for (let i = 0; i < targetPages.length; i++) {
        if (signal.aborted) break;

        const pageNum = targetPages[i];
        setPrintProgress({ current: i + 1, total: targetPages.length });

        let page: PDFPageProxy | null = null;
        const canvas = document.createElement('canvas');

        try {
          page = await doc.getPage(pageNum);
          if (signal.aborted) break;

          const baseVp = page.getViewport({ scale: 1 });
          const fullDocWIn = Math.max(0.1, baseVp.width / 72);
          const fullDocHIn = Math.max(0.1, baseVp.height / 72);

          const pageAnnots = annotations.filter((a) => a.pageNumber === pageNum);
          const { shouldRenderPdfPage, filteredAnnotations } = filterAnnotationsForPrintWhat(
            pageAnnots,
            settings.printWhat
          );

          // Determine sub-region crop (Print Region OR Fit-to-Content ink trim OR full page)
          let normCrop: NormRect = { x: 0, y: 0, width: 1, height: 1 };
          if (isRegionMode && settings.printRegion) {
            normCrop = {
              x: settings.printRegion.x,
              y: settings.printRegion.y,
              width: settings.printRegion.width,
              height: settings.printRegion.height,
            };
          } else if (settings.fitToContent) {
            const detectCanvas = document.createElement('canvas');
            try {
              const detectScale = Math.min(
                2.0,
                1600 / Math.max(1, baseVp.width, baseVp.height)
              );
              const detectVp = page.getViewport({ scale: detectScale });
              detectCanvas.width = Math.max(1, Math.round(detectVp.width));
              detectCanvas.height = Math.max(1, Math.round(detectVp.height));
              const dCtx = detectCanvas.getContext('2d', { willReadFrequently: true });
              if (dCtx) {
                dCtx.fillStyle = '#ffffff';
                dCtx.fillRect(0, 0, detectCanvas.width, detectCanvas.height);
                if (shouldRenderPdfPage) {
                  const dTask = page.render({
                    canvas: detectCanvas,
                    canvasContext: dCtx,
                    viewport: detectVp,
                    intent: 'print',
                  });
                  await dTask.promise;
                }
                if (!signal.aborted && filteredAnnotations.length > 0) {
                  await drawAnnotationsOnThumbnailCanvas({
                    ctx: dCtx,
                    pageAnnotations: filteredAnnotations,
                    canvasWidth: detectCanvas.width,
                    canvasHeight: detectCanvas.height,
                    baseWidthPt: baseVp.width,
                    baseHeightPt: baseVp.height,
                    measureSettings,
                    distanceScale,
                    forPrint: true,
                  });
                }
                if (!signal.aborted) {
                  const detected = detectInkBoundingBoxNorm(detectCanvas, fullDocWIn, fullDocHIn);
                  if (detected) {
                    normCrop = detected;
                  }
                }
              }
            } finally {
              detectCanvas.width = 0;
              detectCanvas.height = 0;
            }
          }

          if (signal.aborted) break;

          const isCropped =
            normCrop.x > 0.001 ||
            normCrop.y > 0.001 ||
            normCrop.width < 0.999 ||
            normCrop.height < 0.999;

          const cropWIn = Math.max(0.05, fullDocWIn * normCrop.width);
          const cropHIn = Math.max(0.05, fullDocHIn * normCrop.height);
          const cropWidthPt = Math.max(1, baseVp.width * normCrop.width);
          const cropHeightPt = Math.max(1, baseVp.height * normCrop.height);

          const { paperWIn, paperHIn } = resolveSheetDimensionsForPageIn(
            cropWIn,
            cropHIn,
            settings,
            customPaperSizes,
            htmlLargestRangePageSizeIn
          );
          const pageScalePct = resolvePageEffectiveScalePct(
            cropWIn,
            cropHIn,
            paperWIn,
            paperHIn,
            settings,
            effectiveMarginsIn,
            htmlUniformFitScalePct
          );
          if (renderedPages.length === 0) {
            firstPageScalePct = pageScalePct;
          }

          // Scale based on the cropped region so detail boxes on huge blueprints print at full 240-300 DPI
          const maxCropSidePt = Math.max(1, cropWidthPt, cropHeightPt);
          const cropAreaPt = Math.max(1, cropWidthPt * cropHeightPt);
          const renderScale = Math.min(
            desiredScale,
            MAX_SIDE_PX / maxCropSidePt,
            Math.sqrt(MAX_CANVAS_PIXELS / cropAreaPt)
          );

          const fullScaledW = baseVp.width * renderScale;
          const fullScaledH = baseVp.height * renderScale;
          const originXPx = isCropped ? normCrop.x * fullScaledW : 0;
          const originYPx = isCropped ? normCrop.y * fullScaledH : 0;

          const vp = isCropped
            ? page.getViewport({
                scale: renderScale,
                offsetX: -originXPx,
                offsetY: -originYPx,
              })
            : page.getViewport({ scale: renderScale });

          canvas.width = Math.max(
            1,
            Math.round(isCropped ? cropWidthPt * renderScale : vp.width)
          );
          canvas.height = Math.max(
            1,
            Math.round(isCropped ? cropHeightPt * renderScale : vp.height)
          );
          const ctx = canvas.getContext('2d', { willReadFrequently: settings.blackAndWhite });
          if (!ctx) continue;

          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          if (shouldRenderPdfPage) {
            const renderTask = page.render({
              canvas,
              canvasContext: ctx,
              viewport: vp,
              intent: 'print',
            });
            const onAbortRender = () => {
              try {
                renderTask.cancel();
              } catch {
                // ignore cancel errors
              }
            };
            signal.addEventListener('abort', onAbortRender, { once: true });
            try {
              await renderTask.promise;
            } catch (renderErr: unknown) {
              if (
                signal.aborted ||
                (renderErr instanceof Error && renderErr.name === 'RenderingCancelledException')
              ) {
                break;
              }
              throw renderErr;
            } finally {
              signal.removeEventListener('abort', onAbortRender);
            }
          }

          if (signal.aborted) break;

          if (filteredAnnotations.length > 0) {
            if (isCropped) {
              ctx.save();
              ctx.translate(-originXPx, -originYPx);
              await drawAnnotationsOnThumbnailCanvas({
                ctx,
                pageAnnotations: filteredAnnotations,
                canvasWidth: fullScaledW,
                canvasHeight: fullScaledH,
                baseWidthPt: baseVp.width,
                baseHeightPt: baseVp.height,
                measureSettings,
                distanceScale,
                forPrint: true,
              });
              ctx.restore();
            } else {
              await drawAnnotationsOnThumbnailCanvas({
                ctx,
                pageAnnotations: filteredAnnotations,
                canvasWidth: canvas.width,
                canvasHeight: canvas.height,
                baseWidthPt: baseVp.width,
                baseHeightPt: baseVp.height,
                measureSettings,
                distanceScale,
                forPrint: true,
              });
            }
          }

          if (signal.aborted) break;

          // Monochrome / Grayscale post-processing
          if (settings.blackAndWhite) {
            applyHighContrastBlackAndWhitePass(canvas, 228);
          } else if (settings.grayscale) {
            ctx.save();
            ctx.globalCompositeOperation = 'saturation';
            ctx.fillStyle = '#808080';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.restore();
          }

          const scaledDocWIn = cropWIn * (pageScalePct / 100);
          const scaledDocHIn = cropHIn * (pageScalePct / 100);
          const tileGrid = settings.tileLargePages
            ? computeTileGrid(
                scaledDocWIn,
                scaledDocHIn,
                paperWIn,
                paperHIn,
                settings.tileOverlapIn,
                effectiveMarginsIn
              )
            : null;

          if (tileGrid && tileGrid.totalTiles > 1) {
            // Slice rendered canvas into cols x rows tiles with configured overlap
            for (let r = 0; r < tileGrid.rows; r++) {
              if (signal.aborted) break;
              for (let c = 0; c < tileGrid.cols; c++) {
                if (signal.aborted) break;
                const tileOriginXIn = c * tileGrid.stepW;
                const tileOriginYIn = r * tileGrid.stepH;
                const tileSliceWIn = Math.min(
                  tileGrid.printableW,
                  Math.max(0.01, scaledDocWIn - tileOriginXIn)
                );
                const tileSliceHIn = Math.min(
                  tileGrid.printableH,
                  Math.max(0.01, scaledDocHIn - tileOriginYIn)
                );

                const sx = Math.max(
                  0,
                  Math.min(canvas.width - 1, Math.round((tileOriginXIn / scaledDocWIn) * canvas.width))
                );
                const sy = Math.max(
                  0,
                  Math.min(
                    canvas.height - 1,
                    Math.round((tileOriginYIn / scaledDocHIn) * canvas.height)
                  )
                );
                const sw = Math.max(
                  1,
                  Math.min(
                    canvas.width - sx,
                    Math.round((tileSliceWIn / scaledDocWIn) * canvas.width)
                  )
                );
                const sh = Math.max(
                  1,
                  Math.min(
                    canvas.height - sy,
                    Math.round((tileSliceHIn / scaledDocHIn) * canvas.height)
                  )
                );

                const tileCanvas = document.createElement('canvas');
                try {
                  tileCanvas.width = sw;
                  tileCanvas.height = sh;
                  const tCtx = tileCanvas.getContext('2d');
                  if (!tCtx) continue;
                  tCtx.fillStyle = '#ffffff';
                  tCtx.fillRect(0, 0, sw, sh);
                  tCtx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);

                  const tileBlob = await new Promise<Blob | null>((res) =>
                    tileCanvas.toBlob(res, 'image/png')
                  );
                  if (signal.aborted) break;
                  if (tileBlob) {
                    const blobUrl = URL.createObjectURL(tileBlob);
                    createdBlobUrls.push(blobUrl);
                    const tileIndex = r * tileGrid.cols + c + 1;
                    renderedPages.push({
                      blobUrl,
                      paperWIn,
                      paperHIn,
                      scaledDocWIn: tileSliceWIn,
                      scaledDocHIn: tileSliceHIn,
                      isTile: true,
                      tileLabel: `Page ${pageNum} · Tile ${tileIndex}/${tileGrid.totalTiles} (R${
                        r + 1
                      }·C${c + 1})`,
                    });
                  }
                } finally {
                  tileCanvas.width = 0;
                  tileCanvas.height = 0;
                }
              }
            }
          } else {
            const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
            if (signal.aborted) break;

            if (blob) {
              const blobUrl = URL.createObjectURL(blob);
              createdBlobUrls.push(blobUrl);
              renderedPages.push({
                blobUrl,
                paperWIn,
                paperHIn,
                scaledDocWIn,
                scaledDocHIn,
              });
            }
          }
        } finally {
          canvas.width = 0;
          canvas.height = 0;
          if (page) {
            const win = virtualWindowRef.current;
            if (pageNum < win.start || pageNum > win.end) {
              try {
                page.cleanup();
              } catch {
                // ignore cleanup errors
              }
            }
          }
        }

        if (signal.aborted) break;
        await new Promise<void>((r) => window.setTimeout(r, 0));
      }

      if (signal.aborted) {
        revokeAllBlobUrls();
        return;
      }

      if (renderedPages.length === 0) {
        showToast('No pages were available to print.');
        return;
      }

      // PORTABILITY-AUDIT [Linux, macOS]: Hidden text/html iframe contentWindow.print() with Blob URL PNG <img> elements.
      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.setAttribute('aria-hidden', 'true');
      document.body.appendChild(iframe);

      const printDoc = iframe.contentDocument;
      const printWin = iframe.contentWindow;
      if (!printDoc || !printWin) {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        revokeAllBlobUrls();
        showToast('Could not open print frame.');
        return;
      }

      printDoc.open();
      printDoc.write(
        '<!DOCTYPE html><html><head><title>Print Document</title></head><body></body></html>'
      );
      printDoc.close();

      const firstPage = renderedPages[0];
      const namedPageRules = renderedPages
        .map(
          (item, idx) =>
            `@page hez-p-${idx} { size: ${item.paperWIn.toFixed(4)}in ${item.paperHIn.toFixed(
              4
            )}in; margin: 0; }`
        )
        .join('\n');

      const styleEl = printDoc.createElement('style');
      styleEl.textContent = `
        @page {
          size: ${firstPage.paperWIn.toFixed(4)}in ${firstPage.paperHIn.toFixed(4)}in;
          margin: 0;
        }
        ${namedPageRules}
        html, body {
          margin: 0;
          padding: 0;
          background: #ffffff;
        }
        .hez-print-page {
          position: relative;
          margin: 0;
          padding: 0;
          background: #ffffff;
          page-break-after: always;
          break-after: page;
          overflow: hidden;
        }
        .hez-print-page:last-child {
          page-break-after: auto;
          break-after: auto;
        }
        .hez-print-page img {
          position: absolute;
          display: block;
          max-width: none;
          max-height: none;
          ${settings.grayscale && !settings.blackAndWhite ? 'filter: grayscale(1);' : ''}
        }
        .hez-crop-mark {
          position: absolute;
          width: 0.18in;
          height: 0.18in;
          pointer-events: none;
          box-sizing: border-box;
        }
        .hez-tile-label {
          position: absolute;
          top: 0.06in;
          left: ${Math.max(0.12, effectiveMarginsIn.left).toFixed(4)}in;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 7pt;
          color: #64748b;
          pointer-events: none;
        }
      `;
      printDoc.head.appendChild(styleEl);

      const loadPromises: Promise<void>[] = [];
      renderedPages.forEach((item, idx) => {
        const wrapper = printDoc.createElement('div');
        wrapper.className = 'hez-print-page';
        wrapper.style.setProperty('page', `hez-p-${idx}`);
        wrapper.style.width = `${item.paperWIn.toFixed(4)}in`;
        wrapper.style.height = `${item.paperHIn.toFixed(4)}in`;

        const img = printDoc.createElement('img');
        img.src = item.blobUrl;
        img.style.width = `${item.scaledDocWIn.toFixed(4)}in`;
        img.style.height = `${item.scaledDocHIn.toFixed(4)}in`;
        const placementOffset = item.isTile
          ? { leftIn: effectiveMarginsIn.left, topIn: effectiveMarginsIn.top }
          : computePagePlacementOffsetIn(
              item.scaledDocWIn,
              item.scaledDocHIn,
              item.paperWIn,
              item.paperHIn,
              pagePlacement,
              effectiveMarginsIn
            );
        img.style.left = `${placementOffset.leftIn.toFixed(4)}in`;
        img.style.top = `${placementOffset.topIn.toFixed(4)}in`;
        wrapper.appendChild(img);

        if (item.isTile) {
          // Subtle corner alignment / cut marks around the tile printable region
          const mLeft = effectiveMarginsIn.left;
          const mTop = effectiveMarginsIn.top;
          const mRight = effectiveMarginsIn.right;
          const mBottom = effectiveMarginsIn.bottom;
          const tileRight = Math.max(mRight, item.paperWIn - (mLeft + item.scaledDocWIn));
          const tileBottom = Math.max(mBottom, item.paperHIn - (mTop + item.scaledDocHIn));
          const tileCorners: Array<Record<string, string>> = [
            {
              left: `${mLeft.toFixed(4)}in`,
              top: `${mTop.toFixed(4)}in`,
              borderTop: '0.6pt solid #334155',
              borderLeft: '0.6pt solid #334155',
            },
            {
              right: `${tileRight.toFixed(4)}in`,
              top: `${mTop.toFixed(4)}in`,
              borderTop: '0.6pt solid #334155',
              borderRight: '0.6pt solid #334155',
            },
            {
              left: `${mLeft.toFixed(4)}in`,
              bottom: `${tileBottom.toFixed(4)}in`,
              borderBottom: '0.6pt solid #334155',
              borderLeft: '0.6pt solid #334155',
            },
            {
              right: `${tileRight.toFixed(4)}in`,
              bottom: `${tileBottom.toFixed(4)}in`,
              borderBottom: '0.6pt solid #334155',
              borderRight: '0.6pt solid #334155',
            },
          ];
          for (const styles of tileCorners) {
            const mark = printDoc.createElement('div');
            mark.className = 'hez-crop-mark';
            Object.assign(mark.style, styles);
            wrapper.appendChild(mark);
          }
          if (item.tileLabel) {
            const lbl = printDoc.createElement('div');
            lbl.className = 'hez-tile-label';
            lbl.textContent = item.tileLabel;
            wrapper.appendChild(lbl);
          }
        } else if (settings.bleedMarks) {
          const insetX = Math.max(0.15, Math.min(item.paperWIn - 0.18, placementOffset.leftIn));
          const insetRight = Math.max(
            0.15,
            Math.min(item.paperWIn - 0.18, item.paperWIn - (placementOffset.leftIn + item.scaledDocWIn))
          );
          const insetY = Math.max(0.15, Math.min(item.paperHIn - 0.18, placementOffset.topIn));
          const insetBottom = Math.max(
            0.15,
            Math.min(item.paperHIn - 0.18, item.paperHIn - (placementOffset.topIn + item.scaledDocHIn))
          );

          const corners: Array<Record<string, string>> = [
            {
              left: `${insetX.toFixed(4)}in`,
              top: `${insetY.toFixed(4)}in`,
              borderTop: '0.75pt solid #000',
              borderLeft: '0.75pt solid #000',
            },
            {
              right: `${insetRight.toFixed(4)}in`,
              top: `${insetY.toFixed(4)}in`,
              borderTop: '0.75pt solid #000',
              borderRight: '0.75pt solid #000',
            },
            {
              left: `${insetX.toFixed(4)}in`,
              bottom: `${insetBottom.toFixed(4)}in`,
              borderBottom: '0.75pt solid #000',
              borderLeft: '0.75pt solid #000',
            },
            {
              right: `${insetRight.toFixed(4)}in`,
              bottom: `${insetBottom.toFixed(4)}in`,
              borderBottom: '0.75pt solid #000',
              borderRight: '0.75pt solid #000',
            },
          ];
          for (const styles of corners) {
            const mark = printDoc.createElement('div');
            mark.className = 'hez-crop-mark';
            Object.assign(mark.style, styles);
            wrapper.appendChild(mark);
          }
        }

        printDoc.body.appendChild(wrapper);
        loadPromises.push(
          typeof img.decode === 'function'
            ? img.decode().catch(() => undefined)
            : new Promise<void>((resolve) => {
                if (img.complete) {
                  resolve();
                } else {
                  img.onload = () => resolve();
                  img.onerror = () => resolve();
                }
              })
        );
      });

      await Promise.all(loadPromises);

      if (signal.aborted) {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        revokeAllBlobUrls();
        return;
      }

      // Record this print job into per-tab Print History (newest first, capped at 100, saved to IndexedDB & .hez)
      recordPrintHistoryEntry(firstPage.paperWIn, firstPage.paperHIn, firstPageScalePct);

      setPrintModalOpenForTab(printTargetTabId, false);

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        if (iframe.parentNode) {
          iframe.parentNode.removeChild(iframe);
        }
        revokeAllBlobUrls();
      };
      const fallbackTimer = window.setTimeout(cleanup, 120000);
      printWin.addEventListener(
        'afterprint',
        () => {
          window.clearTimeout(fallbackTimer);
          cleanup();
        },
        { once: true }
      );
      handedOffToIframe = true;
      printWin.focus();
      printWin.print();
    } catch (err) {
      if (!signal.aborted) {
        console.error('Failed to prepare pages for printing:', err);
        showToast('Failed to prepare document for printing.');
      }
      if (!handedOffToIframe) {
        revokeAllBlobUrls();
      }
    } finally {
      if (printAbortControllerRef.current === controller) {
        printAbortControllerRef.current = null;
      }
      setIsRenderingExactPrint(false);
      setIsCancellingPrint(false);
      setPrintProgress(null);
    }
  };

  return {
    isPrintModalVisibleOnActiveTab,
    isPrintModalVisibleOnActiveTabRef,
    printProgress,
    isRenderingExactPrint,
    isCancellingPrint,
    printAbortControllerRef,
    printSettingsByTabRef,
    activePrintSettings,
    setActivePrintSettings,
    resolveInitialPrintSettingsForTab,
    handleChangePrintSettings,
    handlePrintPdf,
    handleCancelHtmlPrint,
    handleExecuteHtmlPrint,
  };
}
