import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  DocumentViewMode,
  FitMode,
  InspectZoomSettings,
  PageDimension,
  RibbonTab,
  ToolId,
  ZoomMode,
} from '../types/pdf';
import {
  loadInspectZoomSettings,
  saveInspectZoomSettings,
} from '../utils/settingsPersistence';
import { computeInspectZoomScale, pageRenderCache } from '../utils/pageRenderCache';
import { computeWheelZoomScale } from '../utils/viewportZoomMath';

export interface ViewportZoomAndPanDelegates {
  scheduleDebouncedViewHistoryCapture: () => void;
  activeEmptyTypewriterId: string | null;
  isHandTextHoverActive?: boolean;
}

export interface UseViewportZoomAndPanParams {
  activeDocTabId: string | null;
  activeDocTabIdRef: React.MutableRefObject<string | null>;
  pdfDoc: PDFDocumentProxy | null;
  pdfDocRef: React.MutableRefObject<PDFDocumentProxy | null>;
  pdfDocRevision: number;
  pdfDocRevisionRef: React.MutableRefObject<number>;
  numPages: number;
  numPagesRef: React.MutableRefObject<number>;
  currentPage: number;
  currentPageRef: React.MutableRefObject<number>;
  setCurrentPage: React.Dispatch<React.SetStateAction<number>>;
  viewMode: DocumentViewMode;
  pageDimensions: Record<number, PageDimension>;
  pageDimensionsRef: React.MutableRefObject<Record<number, PageDimension>>;
  activeTool: ToolId;
  lockedTool: ToolId | null;
  setActiveTab: React.Dispatch<React.SetStateAction<RibbonTab>>;
  setSelectedAnnotationIds: (updater: string[] | ((prev: string[]) => string[])) => void;
  discardEmptyTypewriter: (deadId: string) => void;
  savedTextPopulatedAnnotIdRef: React.MutableRefObject<string | null>;
  setSavedTextSelectionResetNonce: React.Dispatch<React.SetStateAction<number>>;
  tabScrollMapRef: React.MutableRefObject<Record<string, { left: number; top: number }>>;
  pendingScrollRestoreRef: React.MutableRefObject<{
    tabId: string;
    scrollLeft: number;
    scrollTop: number;
    prevPage?: number;
  } | null>;
  isHydratingTabRef: React.MutableRefObject<boolean>;
  isRestoringViewRef: React.MutableRefObject<boolean>;
  pendingDigitalAutoRotateTabsRef: React.MutableRefObject<Set<string>>;
  digitalAutoRotateTriggeredTabsRef: React.MutableRefObject<Set<string>>;
  runDigitalAutoRotateForTabRef: React.MutableRefObject<(tabId: string) => void>;
  hasBlockingModal: boolean;
  delegatesRef: React.MutableRefObject<ViewportZoomAndPanDelegates>;
}

export function useViewportZoomAndPan({
  activeDocTabId,
  activeDocTabIdRef,
  pdfDoc,
  pdfDocRef,
  pdfDocRevision,
  pdfDocRevisionRef,
  numPages,
  numPagesRef,
  currentPage,
  currentPageRef,
  setCurrentPage,
  viewMode,
  pageDimensions,
  pageDimensionsRef,
  activeTool,
  lockedTool,
  setActiveTab,
  setSelectedAnnotationIds,
  discardEmptyTypewriter,
  savedTextPopulatedAnnotIdRef,
  setSavedTextSelectionResetNonce,
  tabScrollMapRef,
  pendingScrollRestoreRef,
  isHydratingTabRef,
  isRestoringViewRef,
  pendingDigitalAutoRotateTabsRef,
  digitalAutoRotateTriggeredTabsRef,
  runDigitalAutoRotateForTabRef,
  hasBlockingModal,
  delegatesRef,
}: UseViewportZoomAndPanParams) {
  const [virtualWindow, setVirtualWindow] = useState<{ start: number; end: number }>({
    start: 1,
    end: 3,
  });
  const virtualWindowRef = useRef<{ start: number; end: number }>(virtualWindow);
  virtualWindowRef.current = virtualWindow;
  const jumpExpandTimer1Ref = useRef<number | null>(null);
  const jumpExpandTimer2Ref = useRef<number | null>(null);
  const pendingJumpTargetRef = useRef<number | null>(null);
  const jumpProgrammaticScrollTopRef = useRef<number | null>(null);

  const [fitMode, setFitMode] = useState<FitMode>('fit-width');
  const [zoomMode, setZoomMode] = useState<ZoomMode>('fit-width');
  const [scale, setScale] = useState<number>(1.15);
  const [renderScale, setRenderScale] = useState<number>(1.15);
  const [neighborRenderScale, setNeighborRenderScale] = useState<number>(1.15);
  const isWheelZoomRef = useRef<boolean>(false);
  const neighborPromoteTimerRef = useRef<number | null>(null);
  const neighborFallbackTimerRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);

  const [inspectZoomSettings, setInspectZoomSettings] = useState<InspectZoomSettings>(() =>
    loadInspectZoomSettings()
  );
  const handleUpdateInspectZoomSettings = useCallback((patch: Partial<InspectZoomSettings>) => {
    setInspectZoomSettings((prev) => {
      const next: InspectZoomSettings = {
        default12ptPx: Math.max(
          12,
          Math.min(
            48,
            Math.round(
              typeof patch.default12ptPx === 'number' && Number.isFinite(patch.default12ptPx)
                ? patch.default12ptPx
                : prev.default12ptPx
            )
          )
        ),
        blueprint12ptPx: Math.max(
          12,
          Math.min(
            48,
            Math.round(
              typeof patch.blueprint12ptPx === 'number' && Number.isFinite(patch.blueprint12ptPx)
                ? patch.blueprint12ptPx
                : prev.blueprint12ptPx
            )
          )
        ),
        linked: typeof patch.linked === 'boolean' ? patch.linked : prev.linked,
      };
      saveInspectZoomSettings(next);
      return next;
    });
  }, []);
  const activeInspect12ptPx =
    viewMode === 'blueprint'
      ? inspectZoomSettings.blueprint12ptPx
      : inspectZoomSettings.default12ptPx;
  const inspectScale = useMemo(
    () => computeInspectZoomScale(activeInspect12ptPx),
    [activeInspect12ptPx]
  );
  const [isInspectPeekActive, setIsInspectPeekActive] = useState<boolean>(false);
  const activeZInspectRef = useRef<{
    startedAt: number;
    downEventTimeStamp: number;
    prevScale: number;
    prevFitMode: FitMode;
    prevZoomMode: ZoomMode;
    prevScrollLeft: number;
    prevScrollTop: number;
    prevPage: number;
  } | null>(null);
  const lockedInspectReturnRef = useRef<{
    prevScale: number;
    prevFitMode: FitMode;
    prevZoomMode: ZoomMode;
  } | null>(null);
  const mouseInViewportRef = useRef<boolean>(false);
  const lastViewportCursorClientRef = useRef<{ clientX: number; clientY: number } | null>(null);

  // Sync inspectZoomSettings across windows via storage events
  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.storageArea && e.storageArea !== window.localStorage) return;
      if (e.key === null || e.key === 'hezpdf.inspectZoomSettings.v1') {
        setInspectZoomSettings(loadInspectZoomSettings());
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  // Reset inspect peek/return state when switching tabs
  useEffect(() => {
    activeZInspectRef.current = null;
    lockedInspectReturnRef.current = null;
    setIsInspectPeekActive(false);
  }, [activeDocTabId]);

  // Viewport & page DOM refs + zoom/pan refs
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const pageRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const scaleRef = useRef<number>(scale);
  scaleRef.current = scale;
  const pendingZoomAnchorRef = useRef<{
    pageNum: number;
    relX: number;
    relY: number;
    mouseXInVp: number;
    mouseYInVp: number;
    fallbackScrollLeft: number;
    fallbackScrollTop: number;
    pinToTop?: boolean;
  } | null>(null);
  const programmaticZoomSettleRef = useRef<number>(0);
  const [globalPanX, setGlobalPanX] = useState<number>(0);
  const globalPanXRef = useRef<number>(0);
  globalPanXRef.current = globalPanX;
  const [localPanByPage, setLocalPanByPage] = useState<Record<number, number>>({});
  const localPanByPageRef = useRef<Record<number, number>>({});
  localPanByPageRef.current = localPanByPage;

  const getEffectivePagePanX = useCallback((pageNum: number, maxPanPx: number): number => {
    if (maxPanPx <= 0.5) return 0;
    const localVal = localPanByPageRef.current[pageNum];
    if (localVal !== undefined) {
      return Math.max(-maxPanPx, Math.min(maxPanPx, localVal));
    }
    return Math.max(-maxPanPx, Math.min(maxPanPx, globalPanXRef.current));
  }, []);

  const clearLocalPanByPage = useCallback(() => {
    if (Object.keys(localPanByPageRef.current).length > 0) {
      localPanByPageRef.current = {};
      setLocalPanByPage({});
    }
  }, []);

  const panStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    scrollTop: number;
    startPanX: number;
    dragPageNum: number;
    dragPageMaxPan: number;
    isLocalPan: boolean;
  } | null>(null);
  const panPendingPosRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const panRafRef = useRef<number | null>(null);
  const lastScrollActivityNotifyRef = useRef<number>(-Infinity);

  useEffect(() => {
    const vp = viewportRef.current;
    if (vp) {
      vp.dispatchEvent(new CustomEvent('hez-viewport-pan'));
    }
  }, [globalPanX, localPanByPage]);

  const clearJumpExpandTimers = useCallback(() => {
    if (jumpExpandTimer1Ref.current !== null) {
      window.clearTimeout(jumpExpandTimer1Ref.current);
      jumpExpandTimer1Ref.current = null;
    }
    if (jumpExpandTimer2Ref.current !== null) {
      window.clearTimeout(jumpExpandTimer2Ref.current);
      jumpExpandTimer2Ref.current = null;
    }
    pendingJumpTargetRef.current = null;
    jumpProgrammaticScrollTopRef.current = null;
  }, []);

  const runJumpExpandStep1 = useCallback((clamped: number, totalPages: number) => {
    if (jumpExpandTimer1Ref.current !== null) {
      window.clearTimeout(jumpExpandTimer1Ref.current);
      jumpExpandTimer1Ref.current = null;
    }
    if (pendingJumpTargetRef.current !== clamped) return;
    pendingJumpTargetRef.current = null;
    const safeTotal = Math.max(1, totalPages);
    setVirtualWindow({
      start: Math.max(1, clamped - 1),
      end: Math.min(safeTotal, clamped + 1),
    });
    if (jumpExpandTimer2Ref.current !== null) {
      window.clearTimeout(jumpExpandTimer2Ref.current);
    }
    jumpExpandTimer2Ref.current = window.setTimeout(() => {
      jumpExpandTimer2Ref.current = null;
      setVirtualWindow({
        start: Math.max(1, clamped - 2),
        end: Math.min(safeTotal, clamped + 2),
      });
    }, 180);
  }, []);

  const scheduleNeighborScalePromotion = useCallback((targetScale: number, delayMs: number) => {
    if (neighborPromoteTimerRef.current !== null) {
      window.clearTimeout(neighborPromoteTimerRef.current);
    }
    neighborPromoteTimerRef.current = window.setTimeout(() => {
      neighborPromoteTimerRef.current = null;
      if (Math.abs(scaleRef.current - targetScale) <= 0.005) {
        setNeighborRenderScale((prev) =>
          Math.abs(prev - targetScale) < 0.001 ? prev : targetScale
        );
      }
    }, delayMs);
  }, []);

  const handlePrimaryPageRenderComplete = useCallback(
    (pageNumber: number, completedScale: number) => {
      if (pendingJumpTargetRef.current === pageNumber) {
        runJumpExpandStep1(pageNumber, numPagesRef.current);
      }
      const activeTabId = activeDocTabIdRef.current;
      if (activeTabId) {
        pageRenderCache.recordFirstPagePaint(activeTabId);
      }
      if (
        pageNumber === 1 &&
        activeTabId &&
        pendingDigitalAutoRotateTabsRef.current.has(activeTabId) &&
        !digitalAutoRotateTriggeredTabsRef.current.has(activeTabId)
      ) {
        pendingDigitalAutoRotateTabsRef.current.delete(activeTabId);
        digitalAutoRotateTriggeredTabsRef.current.add(activeTabId);
        runDigitalAutoRotateForTabRef.current(activeTabId);
      }
      if (pageNumber !== currentPageRef.current) return;
      if (Math.abs(completedScale - scaleRef.current) > 0.005) return;
      if (neighborFallbackTimerRef.current !== null) {
        window.clearTimeout(neighborFallbackTimerRef.current);
        neighborFallbackTimerRef.current = null;
      }
      scheduleNeighborScalePromotion(completedScale, completedScale > 1.5 ? 420 : 120);
    },
    [
      runJumpExpandStep1,
      scheduleNeighborScalePromotion,
      numPagesRef,
      activeDocTabIdRef,
      pendingDigitalAutoRotateTabsRef,
      digitalAutoRotateTriggeredTabsRef,
      runDigitalAutoRotateForTabRef,
      currentPageRef,
    ]
  );

  // Separate adaptive wheel zoom (35ms on fast pages, 120-150ms on heavy pages) from discrete zoom buttons/presets (0ms)
  useEffect(() => {
    if (neighborPromoteTimerRef.current !== null) {
      window.clearTimeout(neighborPromoteTimerRef.current);
      neighborPromoteTimerRef.current = null;
    }
    if (neighborFallbackTimerRef.current !== null) {
      window.clearTimeout(neighborFallbackTimerRef.current);
      neighborFallbackTimerRef.current = null;
    }
    const fromWheel = isWheelZoomRef.current;
    isWheelZoomRef.current = false;
    if (!fromWheel) {
      setRenderScale(scale);
      return;
    }
    const debounceMs = pageRenderCache.getAdaptiveWheelZoomDebounceMs(
      activeDocTabIdRef.current,
      currentPageRef.current
    );
    const timer = window.setTimeout(() => {
      setRenderScale(scale);
    }, debounceMs);
    return () => window.clearTimeout(timer);
  }, [scale, activeDocTabIdRef, currentPageRef]);

  // Gate ±2 neighbor page re-renders behind primary page completion when zoomed in (renderScale > 1.5)
  useEffect(() => {
    if (neighborFallbackTimerRef.current !== null) {
      window.clearTimeout(neighborFallbackTimerRef.current);
      neighborFallbackTimerRef.current = null;
    }
    if (renderScale <= 1.5) {
      scheduleNeighborScalePromotion(renderScale, 150);
    } else {
      neighborFallbackTimerRef.current = window.setTimeout(() => {
        neighborFallbackTimerRef.current = null;
        scheduleNeighborScalePromotion(renderScale, 250);
      }, 900);
    }
    return () => {
      if (neighborFallbackTimerRef.current !== null) {
        window.clearTimeout(neighborFallbackTimerRef.current);
        neighborFallbackTimerRef.current = null;
      }
    };
  }, [renderScale, currentPage, activeDocTabId, scheduleNeighborScalePromotion]);

  useEffect(() => {
    return () => {
      if (neighborPromoteTimerRef.current !== null) {
        window.clearTimeout(neighborPromoteTimerRef.current);
      }
      if (neighborFallbackTimerRef.current !== null) {
        window.clearTimeout(neighborFallbackTimerRef.current);
      }
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
      }
      if (panRafRef.current !== null) {
        cancelAnimationFrame(panRafRef.current);
        panRafRef.current = null;
      }
      clearJumpExpandTimers();
    };
  }, [clearJumpExpandTimers]);

  // Capture the page and relative coordinates at the viewport center before programmatic zoom changes
  const captureViewportCenterZoomAnchor = useCallback(
    (
      nextScale: number,
      force = false,
      options?: {
        pinToTop?: boolean;
        anchorViewportHeight?: number;
      }
    ) => {
      if (pendingScrollRestoreRef.current) return;
      const vp = viewportRef.current;
      if (!vp) return;
      const oldScale = scaleRef.current;
      if (!force && Math.abs(nextScale - oldScale) < 0.0005) return;

      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
      programmaticZoomSettleRef.current = performance.now() + 120;

      if (options?.pinToTop) {
        pendingZoomAnchorRef.current = {
          pageNum: 1,
          relX: 0.5,
          relY: 0,
          mouseXInVp: vp.clientWidth / 2,
          mouseYInVp: 0,
          fallbackScrollLeft: 0,
          fallbackScrollTop: 0,
          pinToTop: true,
        };
        if (currentPageRef.current > 1) {
          currentPageRef.current = 1;
          setCurrentPage(1);
        }
        pageRenderCache.notifyUserActivity();
        return;
      }

      const vpRect = vp.getBoundingClientRect();
      const centerXInVp = vp.clientWidth / 2;
      const newCenterYInVp = vp.clientHeight / 2;
      const anchorTestHeight =
        options?.anchorViewportHeight && options.anchorViewportHeight > 0
          ? options.anchorViewportHeight
          : vp.clientHeight;
      const anchorCenterYInVp = anchorTestHeight / 2;
      const centerClientX = vpRect.left + centerXInVp;
      const centerClientY = vpRect.top + anchorCenterYInVp;

      const safeOldScale = Math.max(0.01, oldScale);
      const pointY = (anchorCenterYInVp + vp.scrollTop) / safeOldScale;
      const fallbackScrollLeft = (globalPanXRef.current / safeOldScale) * nextScale;
      const fallbackScrollTop = Math.max(0, pointY * nextScale - newCenterYInVp);

      let targetPage = -1;
      let bestDist = Infinity;
      for (const [pStr, el] of Object.entries(pageRefs.current)) {
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (centerClientY >= r.top && centerClientY <= r.bottom) {
          targetPage = Number(pStr);
          bestDist = 0;
          break;
        }
        const dist = centerClientY < r.top ? r.top - centerClientY : centerClientY - r.bottom;
        if (dist < bestDist) {
          bestDist = dist;
          targetPage = Number(pStr);
        }
      }

      const targetEl = targetPage > 0 ? pageRefs.current[targetPage] : null;
      if (targetEl) {
        const pRect = targetEl.getBoundingClientRect();
        pendingZoomAnchorRef.current = {
          pageNum: targetPage,
          relX: (centerClientX - pRect.left) / Math.max(1, pRect.width),
          relY: (centerClientY - pRect.top) / Math.max(1, pRect.height),
          mouseXInVp: centerXInVp,
          mouseYInVp: newCenterYInVp,
          fallbackScrollLeft,
          fallbackScrollTop,
        };
      } else {
        pendingZoomAnchorRef.current = {
          pageNum: -1,
          relX: 0,
          relY: 0,
          mouseXInVp: centerXInVp,
          mouseYInVp: newCenterYInVp,
          fallbackScrollLeft,
          fallbackScrollTop,
        };
      }

      const anchorPageNum = pendingZoomAnchorRef.current.pageNum;
      if (anchorPageNum > 0 && anchorPageNum !== currentPageRef.current) {
        currentPageRef.current = anchorPageNum;
        setCurrentPage(anchorPageNum);
      }

      pageRenderCache.notifyUserActivity();
    },
    [pendingScrollRestoreRef, currentPageRef, setCurrentPage]
  );

  const captureCursorOrCenterZoomAnchor = useCallback(
    (nextScale: number, force = false) => {
      if (pendingScrollRestoreRef.current) return;
      const vp = viewportRef.current;
      if (!vp) return;
      const oldScale = scaleRef.current;
      if (!force && Math.abs(nextScale - oldScale) < 0.0005) return;

      const vpRect = vp.getBoundingClientRect();
      const cursor = lastViewportCursorClientRef.current;
      const isCursorInsideVp =
        mouseInViewportRef.current &&
        cursor !== null &&
        cursor.clientX >= vpRect.left &&
        cursor.clientX <= vpRect.right &&
        cursor.clientY >= vpRect.top &&
        cursor.clientY <= vpRect.bottom;

      if (!isCursorInsideVp || !cursor) {
        captureViewportCenterZoomAnchor(nextScale, force);
        return;
      }

      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
      programmaticZoomSettleRef.current = performance.now() + 120;

      const mouseX = cursor.clientX - vpRect.left;
      const mouseY = cursor.clientY - vpRect.top;
      const safeOldScale = Math.max(0.01, oldScale);
      const dxFromCenter = mouseX - vp.clientWidth / 2;
      const pointY = (mouseY + vp.scrollTop) / safeOldScale;
      const fallbackScrollLeft =
        ((globalPanXRef.current + dxFromCenter) / safeOldScale) * nextScale - dxFromCenter;
      const fallbackScrollTop = Math.max(0, pointY * nextScale - mouseY);

      let targetPage = -1;
      let bestDist = Infinity;
      for (const [pStr, el] of Object.entries(pageRefs.current)) {
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (cursor.clientY >= r.top && cursor.clientY <= r.bottom) {
          targetPage = Number(pStr);
          bestDist = 0;
          break;
        }
        const dist = cursor.clientY < r.top ? r.top - cursor.clientY : cursor.clientY - r.bottom;
        if (dist < bestDist) {
          bestDist = dist;
          targetPage = Number(pStr);
        }
      }

      const targetEl = targetPage > 0 ? pageRefs.current[targetPage] : null;
      if (targetEl) {
        const pRect = targetEl.getBoundingClientRect();
        pendingZoomAnchorRef.current = {
          pageNum: targetPage,
          relX: (cursor.clientX - pRect.left) / Math.max(1, pRect.width),
          relY: (cursor.clientY - pRect.top) / Math.max(1, pRect.height),
          mouseXInVp: mouseX,
          mouseYInVp: mouseY,
          fallbackScrollLeft,
          fallbackScrollTop,
        };
      } else {
        pendingZoomAnchorRef.current = {
          pageNum: -1,
          relX: 0,
          relY: 0,
          mouseXInVp: mouseX,
          mouseYInVp: mouseY,
          fallbackScrollLeft,
          fallbackScrollTop,
        };
      }

      pageRenderCache.notifyUserActivity();
    },
    [captureViewportCenterZoomAnchor, pendingScrollRestoreRef]
  );

  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const prevViewportHeightRef = useRef<number>(viewportSize.height);

  // Dynamic minimum manual zoom = min(Fit Width, Fit Page) for current page & viewport (fallback 0.5)
  const getMinManualScale = useCallback((): number => {
    const vpEl = viewportRef.current;
    if (!vpEl || vpEl.clientWidth <= 0 || vpEl.clientHeight <= 0) {
      return 0.5;
    }
    const dims = pageDimensionsRef.current;
    const dim = dims[currentPageRef.current] || dims[1] || { width: 612, height: 792 };
    const safeW = Math.max(1, dim.width);
    const safeH = Math.max(1, dim.height);
    const fitWidthScale = Math.max(
      0.05,
      Math.min(32.0, Math.max(240, vpEl.clientWidth - 20) / safeW)
    );
    const fitPageScale = Math.max(
      0.05,
      Math.min(
        32.0,
        Math.min(
          Math.max(240, vpEl.clientWidth - 96) / safeW,
          Math.max(240, vpEl.clientHeight - 96) / safeH
        )
      )
    );
    return Number(Math.max(0.05, Math.min(fitWidthScale, fitPageScale)).toFixed(3));
  }, [pageDimensionsRef, currentPageRef]);

  const minScale = useMemo(() => {
    if (viewportSize.width <= 0 || viewportSize.height <= 0) {
      return getMinManualScale();
    }
    const dim = pageDimensions[currentPage] || pageDimensions[1] || { width: 612, height: 792 };
    const safeW = Math.max(1, dim.width);
    const safeH = Math.max(1, dim.height);
    const fitWidthScale = Math.max(
      0.05,
      Math.min(32.0, Math.max(240, viewportSize.width - 20) / safeW)
    );
    const fitPageScale = Math.max(
      0.05,
      Math.min(
        32.0,
        Math.min(
          Math.max(240, viewportSize.width - 96) / safeW,
          Math.max(240, viewportSize.height - 96) / safeH
        )
      )
    );
    return Number(Math.max(0.05, Math.min(fitWidthScale, fitPageScale)).toFixed(3));
  }, [viewportSize, pageDimensions, currentPage, getMinManualScale]);

  const centerPageHorizontally = useCallback(
    (_pageNum?: number) => {
      const vp = viewportRef.current;
      globalPanXRef.current = 0;
      setGlobalPanX(0);
      if (Object.keys(localPanByPageRef.current).length > 0) {
        localPanByPageRef.current = {};
        setLocalPanByPage({});
      }
      if (vp) {
        vp.scrollLeft = 0;
      }
      const tabId = activeDocTabIdRef.current;
      if (tabId) {
        const existing = tabScrollMapRef.current[tabId];
        tabScrollMapRef.current[tabId] = {
          left: 0,
          top: existing ? existing.top : vp ? vp.scrollTop : 0,
        };
      }
    },
    [activeDocTabIdRef, tabScrollMapRef]
  );

  // Compute scale for dynamic fit modes ('fit-width' | 'fit-page')
  const recalculateFitScale = useCallback(
    (mode: FitMode, forceAnchor = false, options?: { fromResize?: boolean }) => {
      if (mode === 'custom') return;
      if (pendingScrollRestoreRef.current) return;
      const vpEl = viewportRef.current;
      if (!vpEl) return;

      const isAtDocumentTop = vpEl.scrollTop <= 4;
      const anchorViewportHeight =
        options?.fromResize && prevViewportHeightRef.current > 0
          ? prevViewportHeightRef.current
          : vpEl.clientHeight;

      let targetPage = currentPageRef.current || currentPage;
      if (isAtDocumentTop) {
        targetPage = 1;
      } else if (!pendingScrollRestoreRef.current && !isRestoringViewRef.current) {
        const vpRect = vpEl.getBoundingClientRect();
        const centerClientY = vpRect.top + anchorViewportHeight / 2;
        let bestPage = -1;
        let bestDist = Infinity;
        for (const [pStr, el] of Object.entries(pageRefs.current)) {
          if (!el) continue;
          const r = el.getBoundingClientRect();
          if (centerClientY >= r.top && centerClientY <= r.bottom) {
            bestPage = Number(pStr);
            bestDist = 0;
            break;
          }
          const dist = centerClientY < r.top ? r.top - centerClientY : centerClientY - r.bottom;
          if (dist < bestDist) {
            bestDist = dist;
            bestPage = Number(pStr);
          }
        }
        if (bestPage > 0) {
          targetPage = bestPage;
        }
      }

      const dim = pageDimensions[targetPage] || pageDimensions[1] || { width: 612, height: 792 };
      // Fit Width uses p-2 (8px per side + 4px buffer = 20px) so the PDF hugs window edges cleanly
      const padOffset = mode === 'fit-width' ? 20 : 96;
      const availW = Math.max(240, vpEl.clientWidth - padOffset);
      const availH = Math.max(240, vpEl.clientHeight - padOffset);

      let next: number | null = null;
      if (mode === 'fit-width') {
        next = Number(Math.max(0.05, Math.min(32.0, availW / dim.width)).toFixed(3));
      } else if (mode === 'fit-page') {
        const s = Math.min(availW / dim.width, availH / dim.height);
        next = Number(Math.max(0.05, Math.min(32.0, s)).toFixed(3));
      }

      if (next !== null) {
        const changed = Math.abs(scaleRef.current - next) >= 0.005;
        if (changed) {
          captureViewportCenterZoomAnchor(next, forceAnchor, {
            pinToTop: isAtDocumentTop,
            anchorViewportHeight: options?.fromResize ? anchorViewportHeight : undefined,
          });
          isWheelZoomRef.current = false;
          scaleRef.current = next;
          setScale(next);
          setRenderScale(next);
        } else {
          // Never leave a stale zoom anchor armed when scale did not actually change
          pendingZoomAnchorRef.current = null;
          if ((mode === 'fit-width' || mode === 'fit-page') && !isRestoringViewRef.current) {
            if (isAtDocumentTop && vpEl.scrollTop !== 0) {
              vpEl.scrollTop = 0;
            }
            centerPageHorizontally(targetPage);
          }
        }
      }
    },
    [
      currentPage,
      pageDimensions,
      captureViewportCenterZoomAnchor,
      centerPageHorizontally,
      pendingScrollRestoreRef,
      currentPageRef,
      isRestoringViewRef,
    ]
  );

  // Compute zoom scale for fit modes
  const applyZoomMode = useCallback(
    (mode: ZoomMode) => {
      setZoomMode(mode);
      if (mode === 'actual') {
        captureViewportCenterZoomAnchor(1.0);
        isWheelZoomRef.current = false;
        scaleRef.current = 1.0;
        setFitMode('custom');
        setScale(1.0);
        setRenderScale(1.0);
        return;
      }
      if (mode === 'fit-width') {
        const modeChanging = fitMode !== 'fit-width';
        setFitMode('fit-width');
        recalculateFitScale('fit-width', modeChanging);
        return;
      }
      if (mode === 'fit-page') {
        const modeChanging = fitMode !== 'fit-page';
        setFitMode('fit-page');
        recalculateFitScale('fit-page', modeChanging);
        return;
      }
      if (mode === 'fit-visible') {
        setFitMode('custom');
        const vpEl = viewportRef.current;
        const dim = pageDimensions[currentPage] || pageDimensions[1] || { width: 612, height: 792 };
        if (!vpEl) return;
        const availW = Math.max(240, vpEl.clientWidth - 96);
        const next = Number(
          Math.max(0.05, Math.min(32.0, (availW * 0.94) / dim.width)).toFixed(3)
        );
        captureViewportCenterZoomAnchor(next);
        isWheelZoomRef.current = false;
        scaleRef.current = next;
        setScale(next);
        setRenderScale(next);
        return;
      }
      setFitMode('custom');
    },
    [currentPage, pageDimensions, fitMode, recalculateFitScale, captureViewportCenterZoomAnchor]
  );

  const focusViewport = useCallback(() => {
    viewportRef.current?.focus({ preventScroll: true });
  }, []);

  const handleInspectZoom = useCallback(() => {
    lockedInspectReturnRef.current = {
      prevScale: scaleRef.current,
      prevFitMode: fitMode,
      prevZoomMode: zoomMode,
    };
    captureViewportCenterZoomAnchor(inspectScale, true);
    isWheelZoomRef.current = false;
    scaleRef.current = inspectScale;
    setFitMode('custom');
    setZoomMode('custom');
    setScale(inspectScale);
    setRenderScale(inspectScale);
    focusViewport();
  }, [inspectScale, fitMode, zoomMode, captureViewportCenterZoomAnchor, focusViewport]);

  const handleSetZoomScale = useCallback(
    (nextScale: number) => {
      const minManual = getMinManualScale();
      const clamped = Number(Math.max(minManual, Math.min(32.0, nextScale)).toFixed(3));
      captureViewportCenterZoomAnchor(clamped);
      isWheelZoomRef.current = false;
      scaleRef.current = clamped;
      setFitMode('custom');
      setZoomMode('custom');
      setScale(clamped);
      setRenderScale(clamped);
    },
    [getMinManualScale, captureViewportCenterZoomAnchor]
  );

  const handleZoomStep = useCallback(
    (delta: number) => {
      const s = scaleRef.current;
      const step =
        delta > 0
          ? s >= 16
            ? 4
            : s >= 8
            ? 2
            : s >= 4
            ? 1
            : s >= 2
            ? 0.5
            : s >= 1
            ? 0.25
            : s >= 0.5
            ? 0.1
            : 0.05
          : -(s > 16
              ? 4
              : s > 8
              ? 2
              : s > 4
              ? 1
              : s > 2
              ? 0.5
              : s > 1
              ? 0.25
              : s > 0.5
              ? 0.1
              : 0.05);
      const minManual = getMinManualScale();
      const next = Number(Math.max(minManual, Math.min(32.0, s + step)).toFixed(3));
      captureViewportCenterZoomAnchor(next);
      isWheelZoomRef.current = false;
      scaleRef.current = next;
      setFitMode('custom');
      setZoomMode('custom');
      setScale(next);
      setRenderScale(next);
    },
    [getMinManualScale, captureViewportCenterZoomAnchor]
  );

  // ResizeObserver for responsive Fit Width / Fit Page recalculation and dynamic minScale tracking
  useEffect(() => {
    const vpEl = viewportRef.current;
    if (!vpEl) return;
    const syncVpSize = () => {
      const w = vpEl.clientWidth;
      const h = vpEl.clientHeight;
      setViewportSize((prev) =>
        prev.width === w && prev.height === h ? prev : { width: w, height: h }
      );
    };
    syncVpSize();
    if (prevViewportHeightRef.current <= 0 && vpEl.clientHeight > 0) {
      prevViewportHeightRef.current = vpEl.clientHeight;
    }
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      syncVpSize();
      if (fitMode === 'fit-width' || fitMode === 'fit-page') {
        recalculateFitScale(fitMode, false, { fromResize: true });
      }
      if (vpEl.clientHeight > 0) {
        prevViewportHeightRef.current = vpEl.clientHeight;
      }
    });
    ro.observe(vpEl);
    return () => ro.disconnect();
  }, [fitMode, numPages, activeDocTabId, recalculateFitScale]);

  const pendingScrollRestoreRafIdRef = useRef<number | null>(null);

  const prevFitAutoRecalcRef = useRef<{
    fitMode: FitMode;
    pdfDoc: PDFDocumentProxy | null;
    numPages: number;
    activeDocTabId: string | null;
    currentPage: number;
    pageDimensions: Record<number, PageDimension>;
  } | null>(null);

  // Auto-recalculate Fit Width / Fit Page on PDF upload, page navigation, or page rotation/dimension updates
  useEffect(() => {
    const prev = prevFitAutoRecalcRef.current;
    prevFitAutoRecalcRef.current = {
      fitMode,
      pdfDoc,
      numPages,
      activeDocTabId,
      currentPage,
      pageDimensions,
    };
    const areDimsStructurallyEqual = (
      a: Record<number, PageDimension>,
      b: Record<number, PageDimension>
    ): boolean => {
      if (a === b) return true;
      const aKeys = Object.keys(a);
      const bKeys = Object.keys(b);
      if (aKeys.length !== bKeys.length) return false;
      for (let i = 0; i < aKeys.length; i++) {
        const key = Number(aKeys[i]);
        const da = a[key];
        const db = b[key];
        if (!da || !db) return false;
        if (
          Math.abs(da.width - db.width) > 0.01 ||
          Math.abs(da.height - db.height) > 0.01 ||
          (da.rotation || 0) !== (db.rotation || 0)
        ) {
          return false;
        }
      }
      return true;
    };
    // Do NOT reset pan or re-run fit recalculation during an in-place desktop revision refresh
    // or referential pageDimensions churn when the same active document & dimensions remain unchanged.
    const isInPlaceDesktopDocSwap =
      prev !== null &&
      numPages > 0 &&
      prev.activeDocTabId === activeDocTabId &&
      prev.numPages === numPages &&
      prev.fitMode === fitMode &&
      prev.currentPage === currentPage &&
      areDimsStructurallyEqual(prev.pageDimensions, pageDimensions);
    if (isInPlaceDesktopDocSwap) {
      return;
    }
    if (fitMode === 'fit-width' || fitMode === 'fit-page') {
      globalPanXRef.current = 0;
      setGlobalPanX(0);
      clearLocalPanByPage();
      recalculateFitScale(fitMode);
    }
  }, [
    fitMode,
    pdfDoc,
    numPages,
    activeDocTabId,
    currentPage,
    pageDimensions,
    recalculateFitScale,
    clearLocalPanByPage,
  ]);

  // Mouse-centered Ctrl+Wheel zoom (non-passive so browser page zoom is cleanly intercepted)
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) {
        // Any user-initiated wheel scroll supersedes stale pending zoom anchors or scroll restores
        pendingZoomAnchorRef.current = null;
        pendingScrollRestoreRef.current = null;
        if (pendingScrollRestoreRafIdRef.current !== null) {
          cancelAnimationFrame(pendingScrollRestoreRafIdRef.current);
          pendingScrollRestoreRafIdRef.current = null;
        }
        if (e.shiftKey || Math.abs(e.deltaX) > 0) {
          const deltaX = e.deltaX !== 0 ? e.deltaX : e.shiftKey ? e.deltaY : 0;
          if (deltaX !== 0) {
            const curPage = currentPageRef.current;
            const curDim =
              pageDimensionsRef.current[curPage] ||
              pageDimensionsRef.current[1] || { width: 612, height: 792 };
            const activePageWidthPx =
              pageRefs.current[curPage]?.offsetWidth ?? curDim.width * scaleRef.current;
            const activeMaxPan = Math.max(0, (activePageWidthPx - vp.clientWidth) / 2);
            if (activeMaxPan > 0.5) {
              e.preventDefault();
              const isLocalPan =
                Math.abs(globalPanXRef.current) > activeMaxPan + 0.5 ||
                localPanByPageRef.current[curPage] !== undefined;
              const basePanX = getEffectivePagePanX(curPage, activeMaxPan);
              const nextPanX = Math.max(
                -activeMaxPan,
                Math.min(activeMaxPan, basePanX + deltaX)
              );
              if (isLocalPan) {
                localPanByPageRef.current = {
                  ...localPanByPageRef.current,
                  [curPage]: nextPanX,
                };
                setLocalPanByPage(localPanByPageRef.current);
              } else {
                globalPanXRef.current = nextPanX;
                setGlobalPanX(nextPanX);
                const liveTabId = activeDocTabIdRef.current;
                if (liveTabId) {
                  tabScrollMapRef.current[liveTabId] = {
                    left: nextPanX,
                    top: vp.scrollTop,
                  };
                }
              }
              pageRenderCache.notifyUserActivity(1200);
            }
          }
        }
        return;
      }
      e.preventDefault();

      const oldScale = scaleRef.current;
      const minManual = getMinManualScale();
      const nextScale = computeWheelZoomScale(oldScale, e.deltaY, minManual, 32.0);
      if (Math.abs(nextScale - oldScale) < 0.0005) return;

      const rect = vp.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;
      const dxFromCenter = mouseX - vp.clientWidth / 2;
      const pointY = (mouseY + vp.scrollTop) / oldScale;
      const newScrollLeft =
        ((globalPanXRef.current + dxFromCenter) / oldScale) * nextScale - dxFromCenter;
      const newScrollTop = pointY * nextScale - mouseY;

      let targetPage = 1;
      let bestDist = Infinity;
      for (const [pStr, el] of Object.entries(pageRefs.current)) {
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (e.clientY >= r.top && e.clientY <= r.bottom) {
          targetPage = Number(pStr);
          bestDist = 0;
          break;
        }
        const dist = e.clientY < r.top ? r.top - e.clientY : e.clientY - r.bottom;
        if (dist < bestDist) {
          bestDist = dist;
          targetPage = Number(pStr);
        }
      }

      const targetEl = pageRefs.current[targetPage];
      if (targetEl) {
        const pRect = targetEl.getBoundingClientRect();
        pendingZoomAnchorRef.current = {
          pageNum: targetPage,
          relX: (e.clientX - pRect.left) / Math.max(1, pRect.width),
          relY: (e.clientY - pRect.top) / Math.max(1, pRect.height),
          mouseXInVp: mouseX,
          mouseYInVp: mouseY,
          fallbackScrollLeft: newScrollLeft,
          fallbackScrollTop: newScrollTop,
        };
      } else {
        pendingZoomAnchorRef.current = {
          pageNum: -1,
          relX: 0,
          relY: 0,
          mouseXInVp: mouseX,
          mouseYInVp: mouseY,
          fallbackScrollLeft: newScrollLeft,
          fallbackScrollTop: newScrollTop,
        };
      }

      pageRenderCache.notifyUserActivity();
      isWheelZoomRef.current = true;
      scaleRef.current = nextScale;
      setFitMode('custom');
      setZoomMode('custom');
      setScale(nextScale);
    };

    vp.addEventListener('wheel', handleWheel, { passive: false });
    return () => vp.removeEventListener('wheel', handleWheel);
  }, [
    pdfDoc,
    numPages,
    activeDocTabId,
    getMinManualScale,
    getEffectivePagePanX,
    currentPageRef,
    pageDimensionsRef,
    activeDocTabIdRef,
    tabScrollMapRef,
  ]);

  // Compute visible page window with ±2 buffer for viewport virtualization
  const recomputeVirtualWindow = useCallback(() => {
    if (pendingJumpTargetRef.current !== null || jumpExpandTimer2Ref.current !== null) return;
    const vp = viewportRef.current;
    const hasRenderableDoc =
      numPages > 0 &&
      (Boolean(pdfDoc) ||
        Boolean(
          activeDocTabId && pageRenderCache.isPdfiumDocRegistered(activeDocTabId, pdfDocRevision)
        ));
    if (!vp || !hasRenderableDoc) return;

    const viewTop = vp.scrollTop;
    const viewBottom = viewTop + Math.max(1, vp.clientHeight);
    let firstVisible: number | null = null;
    let lastVisible: number | null = null;

    for (let p = 1; p <= numPages; p++) {
      const el = pageRefs.current[p];
      if (!el) continue;
      const top = el.offsetParent === vp ? el.offsetTop : el.offsetTop - vp.offsetTop;
      const bottom = top + el.offsetHeight;
      if (bottom >= viewTop && top <= viewBottom) {
        if (firstVisible === null) firstVisible = p;
        lastVisible = p;
      } else if (firstVisible !== null && top > viewBottom) {
        break;
      }
    }

    const localKeys = Object.keys(localPanByPageRef.current);
    if (localKeys.length > 0) {
      let removedAny = false;
      const nextLocalMap = { ...localPanByPageRef.current };
      for (const k of localKeys) {
        const pNum = Number(k);
        const el = pageRefs.current[pNum];
        if (!el) continue;
        const top = el.offsetParent === vp ? el.offsetTop : el.offsetTop - vp.offsetTop;
        const bottom = top + el.offsetHeight;
        if (bottom < viewTop || top > viewBottom) {
          delete nextLocalMap[pNum];
          removedAny = true;
        }
      }
      if (removedAny) {
        localPanByPageRef.current = nextLocalMap;
        setLocalPanByPage(nextLocalMap);
      }
    }

    const anchorFirst = firstVisible ?? currentPageRef.current;
    const anchorLast = lastVisible ?? anchorFirst;
    const nextStart = Math.max(1, anchorFirst - 2);
    const nextEnd = Math.min(numPages, anchorLast + 2);

    setVirtualWindow((prev) =>
      prev.start === nextStart && prev.end === nextEnd ? prev : { start: nextStart, end: nextEnd }
    );
  }, [numPages, pdfDoc, activeDocTabId, pdfDocRevision, currentPageRef]);

  const syncCurrentPageToViewportCenter = useCallback(
    (fallbackPage?: number) => {
      const vp = viewportRef.current;
      if (!vp || numPages <= 0) return;
      if (vp.scrollTop <= 4 && (!fallbackPage || fallbackPage === 1)) {
        currentPageRef.current = 1;
        setCurrentPage(1);
        recomputeVirtualWindow();
        return;
      }
      const vpCenterY = vp.scrollTop + vp.clientHeight * 0.5;
      let resolvedPage =
        fallbackPage && fallbackPage > 0 ? fallbackPage : currentPageRef.current;
      let foundContaining = false;
      let nearestPage = -1;
      let bestDist = Infinity;

      for (let p = 1; p <= numPages; p++) {
        const el = pageRefs.current[p];
        if (!el) continue;
        const top = el.offsetParent === vp ? el.offsetTop : el.offsetTop - vp.offsetTop;
        const bottom = top + el.offsetHeight;
        if (vpCenterY >= top && vpCenterY <= bottom) {
          resolvedPage = p;
          foundContaining = true;
          break;
        }
        const dist = vpCenterY < top ? top - vpCenterY : vpCenterY - bottom;
        if (dist < bestDist) {
          bestDist = dist;
          nearestPage = p;
        }
      }

      if (!foundContaining && nearestPage > 0) {
        resolvedPage = nearestPage;
      }

      if (resolvedPage > 0) {
        resolvedPage = Math.max(1, Math.min(numPages, resolvedPage));
        currentPageRef.current = resolvedPage;
        setCurrentPage(resolvedPage);
        recomputeVirtualWindow();
      }
    },
    [numPages, recomputeVirtualWindow, currentPageRef, setCurrentPage]
  );

  // Synchronize scroll offset right after zoom layout commits OR restore cached tab scroll position
  useLayoutEffect(() => {
    const anchor = pendingZoomAnchorRef.current;
    const vp = viewportRef.current;
    const hasRenderableDoc =
      numPages > 0 &&
      (Boolean(pdfDoc) ||
        Boolean(
          activeDocTabId && pageRenderCache.isPdfiumDocRegistered(activeDocTabId, pdfDocRevision)
        ));
    if (anchor && vp) {
      pendingZoomAnchorRef.current = null;
      pendingScrollRestoreRef.current = null;
      if (pendingScrollRestoreRafIdRef.current !== null) {
        cancelAnimationFrame(pendingScrollRestoreRafIdRef.current);
        pendingScrollRestoreRafIdRef.current = null;
      }
      if (fitMode === 'fit-width' || fitMode === 'fit-page') {
        programmaticZoomSettleRef.current = performance.now() + 120;
      } else {
        programmaticZoomSettleRef.current = 0;
      }
      if (anchor.pinToTop) {
        globalPanXRef.current = 0;
        setGlobalPanX(0);
        clearLocalPanByPage();
        vp.scrollLeft = 0;
        vp.scrollTop = 0;
        if (numPages > 0) {
          currentPageRef.current = 1;
          setCurrentPage(1);
          recomputeVirtualWindow();
        }
        if ((fitMode === 'fit-width' || fitMode === 'fit-page') && !isRestoringViewRef.current) {
          centerPageHorizontally(1);
        }
        if (activeDocTabId) {
          tabScrollMapRef.current[activeDocTabId] = {
            left: globalPanXRef.current,
            top: 0,
          };
        }
        return;
      }
      const pageEl = anchor.pageNum > 0 ? pageRefs.current[anchor.pageNum] : null;
      if (pageEl) {
        const vpRect = vp.getBoundingClientRect();
        const pRect = pageEl.getBoundingClientRect();
        const currClientX = pRect.left + anchor.relX * pRect.width;
        const currClientY = pRect.top + anchor.relY * pRect.height;
        const targetClientX = vpRect.left + anchor.mouseXInVp;
        const targetClientY = vpRect.top + anchor.mouseYInVp;
        const dx = currClientX - targetClientX;
        const targetMaxPan = Math.max(0, (pRect.width - vp.clientWidth) / 2);
        const basePanX = getEffectivePagePanX(anchor.pageNum, targetMaxPan);
        if (fitMode === 'fit-width' || fitMode === 'fit-page') {
          globalPanXRef.current = 0;
          setGlobalPanX(0);
          clearLocalPanByPage();
        } else {
          const nextPanX = Math.max(-targetMaxPan, Math.min(targetMaxPan, basePanX + dx));
          const isLocalAnchor =
            Math.abs(globalPanXRef.current) > targetMaxPan + 0.5 ||
            localPanByPageRef.current[anchor.pageNum] !== undefined;
          if (isLocalAnchor) {
            if (targetMaxPan > 0.5) {
              localPanByPageRef.current = {
                ...localPanByPageRef.current,
                [anchor.pageNum]: nextPanX,
              };
              setLocalPanByPage(localPanByPageRef.current);
            } else if (localPanByPageRef.current[anchor.pageNum] !== undefined) {
              const nextMap = { ...localPanByPageRef.current };
              delete nextMap[anchor.pageNum];
              localPanByPageRef.current = nextMap;
              setLocalPanByPage(nextMap);
            }
          } else {
            globalPanXRef.current = nextPanX;
            setGlobalPanX(nextPanX);
          }
        }
        vp.scrollLeft = 0;

        let nextScrollTop = vp.scrollTop + (currClientY - targetClientY);
        if (fitMode === 'fit-width' || fitMode === 'fit-page') {
          const pageTop = vp.scrollTop + (pRect.top - vpRect.top);
          const pageBottom = pageTop + pRect.height;
          if (pRect.height <= vp.clientHeight) {
            nextScrollTop = pageTop + pRect.height / 2 - vp.clientHeight / 2;
          } else {
            const minCenterY = Math.min(pageTop + 4, pageTop + pRect.height / 2);
            const maxCenterY = Math.max(pageBottom - 4, pageTop + pRect.height / 2);
            nextScrollTop = Math.max(
              minCenterY - vp.clientHeight / 2,
              Math.min(maxCenterY - vp.clientHeight / 2, nextScrollTop)
            );
          }
        }
        vp.scrollTop = Math.max(0, nextScrollTop);
      } else {
        const nextPanX =
          fitMode === 'fit-width' || fitMode === 'fit-page' ? 0 : anchor.fallbackScrollLeft;
        globalPanXRef.current = nextPanX;
        setGlobalPanX(nextPanX);
        if (fitMode === 'fit-width' || fitMode === 'fit-page') {
          clearLocalPanByPage();
        }
        vp.scrollLeft = 0;
        vp.scrollTop = anchor.fallbackScrollTop;
      }

      syncCurrentPageToViewportCenter(anchor.pageNum);

      const targetAnchorPage =
        anchor.pageNum > 0 ? anchor.pageNum : currentPageRef.current || currentPage;
      if ((fitMode === 'fit-width' || fitMode === 'fit-page') && !isRestoringViewRef.current) {
        centerPageHorizontally(targetAnchorPage);
      }
      if (activeDocTabId) {
        tabScrollMapRef.current[activeDocTabId] = {
          left: globalPanXRef.current,
          top: vp.scrollTop,
        };
      }
      return;
    }

    const pendingRestore = pendingScrollRestoreRef.current;
    if (
      pendingRestore &&
      pendingRestore.tabId === activeDocTabId &&
      vp &&
      hasRenderableDoc
    ) {
      const savedPrevPage = pendingRestore.prevPage;
      vp.scrollTop = pendingRestore.scrollTop;
      vp.scrollLeft = 0;
      clearLocalPanByPage();
      globalPanXRef.current = pendingRestore.scrollLeft;
      setGlobalPanX(pendingRestore.scrollLeft);
      pendingScrollRestoreRef.current = null;
      syncCurrentPageToViewportCenter(savedPrevPage);
      if (pendingScrollRestoreRafIdRef.current !== null) {
        cancelAnimationFrame(pendingScrollRestoreRafIdRef.current);
        pendingScrollRestoreRafIdRef.current = null;
      }
      const rafId = requestAnimationFrame(() => {
        pendingScrollRestoreRafIdRef.current = null;
        if (viewportRef.current) {
          viewportRef.current.scrollTop = pendingRestore.scrollTop;
          viewportRef.current.scrollLeft = 0;
          clearLocalPanByPage();
          globalPanXRef.current = pendingRestore.scrollLeft;
          setGlobalPanX(pendingRestore.scrollLeft);
          pendingScrollRestoreRef.current = null;
          syncCurrentPageToViewportCenter(savedPrevPage);
        }
      });
      pendingScrollRestoreRafIdRef.current = rafId;
      return () => {
        cancelAnimationFrame(rafId);
        if (pendingScrollRestoreRafIdRef.current === rafId) {
          pendingScrollRestoreRafIdRef.current = null;
        }
      };
    }

    if (
      !anchor &&
      !pendingRestore &&
      hasRenderableDoc &&
      (fitMode === 'fit-width' || fitMode === 'fit-page') &&
      !isRestoringViewRef.current
    ) {
      centerPageHorizontally(currentPage);
    }
  }, [
    scale,
    fitMode,
    pdfDoc,
    pdfDocRevision,
    numPages,
    pageDimensions,
    activeDocTabId,
    currentPage,
    centerPageHorizontally,
    recomputeVirtualWindow,
    syncCurrentPageToViewportCenter,
    getEffectivePagePanX,
    clearLocalPanByPage,
    currentPageRef,
    isRestoringViewRef,
    pendingScrollRestoreRef,
    tabScrollMapRef,
  ]);

  useEffect(() => {
    const hasRenderableDoc =
      numPages > 0 &&
      (Boolean(pdfDoc) ||
        Boolean(
          activeDocTabId && pageRenderCache.isPdfiumDocRegistered(activeDocTabId, pdfDocRevision)
        ));
    if (!hasRenderableDoc) return;
    const rafId = requestAnimationFrame(() => {
      recomputeVirtualWindow();
    });
    const vp = viewportRef.current;
    let ro: ResizeObserver | null = null;
    if (vp && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        recomputeVirtualWindow();
      });
      ro.observe(vp);
    }
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [
    pdfDoc,
    pdfDocRevision,
    numPages,
    scale,
    pageDimensions,
    activeDocTabId,
    recomputeVirtualWindow,
  ]);

  // Scroll tracking for currentPage indicator + per-tab scroll position cache + virtualization
  const handleViewportScroll = () => {
    const vp = viewportRef.current;
    const hasRenderableDoc = Boolean(
      pdfDoc ||
        (activeDocTabId && pageRenderCache.isPdfiumDocRegistered(activeDocTabId, pdfDocRevision))
    );
    if (!vp || numPages === 0 || !hasRenderableDoc || !activeDocTabId) {
      return;
    }
    if (jumpProgrammaticScrollTopRef.current !== null) {
      const expectedTop = jumpProgrammaticScrollTopRef.current;
      jumpProgrammaticScrollTopRef.current = null;
      if (Math.abs(vp.scrollTop - expectedTop) <= 2) {
        tabScrollMapRef.current[activeDocTabId] = {
          left: globalPanXRef.current,
          top: vp.scrollTop,
        };
        return;
      }
    }
    // Any user-initiated viewport scroll supersedes stale pending zoom anchors and scroll restores
    // so an unconsumed restore ref can never hijack a later pdfDocRevision bump.
    pendingZoomAnchorRef.current = null;
    pendingScrollRestoreRef.current = null;
    if (pendingScrollRestoreRafIdRef.current !== null) {
      cancelAnimationFrame(pendingScrollRestoreRafIdRef.current);
      pendingScrollRestoreRafIdRef.current = null;
    }
    if (pendingJumpTargetRef.current !== null || jumpExpandTimer2Ref.current !== null) {
      clearJumpExpandTimers();
    }
    const nowMs = performance.now();
    if (nowMs - lastScrollActivityNotifyRef.current >= 200) {
      lastScrollActivityNotifyRef.current = nowMs;
      pageRenderCache.notifyUserActivity(1200);
    }
    if (scaleRef.current > 1.5 && neighborPromoteTimerRef.current !== null) {
      scheduleNeighborScalePromotion(scaleRef.current, 420);
    }
    tabScrollMapRef.current[activeDocTabId] = {
      left: globalPanXRef.current,
      top: vp.scrollTop,
    };
    if (!isRestoringViewRef.current && !isHydratingTabRef.current) {
      delegatesRef.current.scheduleDebouncedViewHistoryCapture();
    }

    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const vpNow = viewportRef.current;
      const liveTabId = activeDocTabIdRef.current;
      const hasRenderableDocNow = Boolean(
        pdfDocRef.current ||
          (liveTabId &&
            pageRenderCache.isPdfiumDocRegistered(liveTabId, pdfDocRevisionRef.current))
      );
      if (
        !vpNow ||
        numPagesRef.current === 0 ||
        !hasRenderableDocNow ||
        pendingScrollRestoreRef.current
      ) {
        return;
      }

      const curPage = currentPageRef.current;
      const vpCenterY = vpNow.scrollTop + vpNow.clientHeight * 0.5;
      const viewTop = vpNow.scrollTop;
      const viewBottom = viewTop + Math.max(1, vpNow.clientHeight);

      let nextPage = curPage;
      let foundContainingPage = false;
      let nearestPage = curPage;
      let minEdgeDist = Infinity;
      let gapPrevPage: number | null = null;
      let gapNextPage: number | null = null;
      let firstVisible: number | null = null;
      let lastVisible: number | null = null;

      for (let p = 1; p <= numPages; p++) {
        const el = pageRefs.current[p];
        if (!el) continue;
        const top = el.offsetParent === vpNow ? el.offsetTop : el.offsetTop - vpNow.offsetTop;
        const bottom = top + el.offsetHeight;

        if (bottom >= viewTop && top <= viewBottom) {
          if (firstVisible === null) firstVisible = p;
          lastVisible = p;
        }

        if (!foundContainingPage) {
          if (vpCenterY >= top && vpCenterY <= bottom) {
            nextPage = p;
            foundContainingPage = true;
          } else {
            const edgeDist = vpCenterY < top ? top - vpCenterY : vpCenterY - bottom;
            if (edgeDist < minEdgeDist) {
              minEdgeDist = edgeDist;
              nearestPage = p;
            }
            if (bottom < vpCenterY) {
              gapPrevPage = p;
            } else if (top > vpCenterY && gapNextPage === null) {
              gapNextPage = p;
            }
          }
        }
      }

      const localKeys = Object.keys(localPanByPageRef.current);
      if (localKeys.length > 0) {
        let removedAny = false;
        const nextLocalMap = { ...localPanByPageRef.current };
        for (const k of localKeys) {
          const pNum = Number(k);
          const el = pageRefs.current[pNum];
          if (!el) continue;
          const top = el.offsetParent === vpNow ? el.offsetTop : el.offsetTop - vpNow.offsetTop;
          const bottom = top + el.offsetHeight;
          if (bottom < viewTop || top > viewBottom) {
            delete nextLocalMap[pNum];
            removedAny = true;
          }
        }
        if (removedAny) {
          localPanByPageRef.current = nextLocalMap;
          setLocalPanByPage(nextLocalMap);
        }
      }

      if (!foundContainingPage) {
        const bordersGap =
          (gapPrevPage !== null && curPage === gapPrevPage) ||
          (gapNextPage !== null && curPage === gapNextPage);
        nextPage = bordersGap ? curPage : nearestPage;
      }

      const isProgrammaticZoomSettling =
        (fitMode === 'fit-width' || fitMode === 'fit-page') &&
        performance.now() < programmaticZoomSettleRef.current;
      if (!isProgrammaticZoomSettling && nextPage !== curPage) {
        currentPageRef.current = nextPage;
        setCurrentPage(nextPage);
      }

      const effectivePage = isProgrammaticZoomSettling ? curPage : nextPage;
      const anchorFirst = firstVisible ?? effectivePage;
      const anchorLast = lastVisible ?? anchorFirst;
      const nextStart = Math.max(1, anchorFirst - 2);
      const nextEnd = Math.min(numPages, anchorLast + 2);
      setVirtualWindow((prev) =>
        prev.start === nextStart && prev.end === nextEnd ? prev : { start: nextStart, end: nextEnd }
      );
    });
  };

  // Hand tool panning on viewport + delete empty typewriter box when clicking viewport outside it
  const handleViewportPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const activeEmptyTypewriterId = delegatesRef.current.activeEmptyTypewriterId;
    if (
      activeEmptyTypewriterId &&
      !target?.closest(`[data-editing-annot-id="${activeEmptyTypewriterId}"]`)
    ) {
      const deadId = activeEmptyTypewriterId;
      if (savedTextPopulatedAnnotIdRef.current === deadId) {
        savedTextPopulatedAnnotIdRef.current = null;
        setSavedTextSelectionResetNonce((n) => n + 1);
      }
      discardEmptyTypewriter(deadId);
      setSelectedAnnotationIds([]);
      if (lockedTool === null && activeTool !== 'flat-edit') {
        setActiveTab('home');
      }
    } else if (
      savedTextPopulatedAnnotIdRef.current &&
      !target?.closest(`[data-editing-annot-id="${savedTextPopulatedAnnotIdRef.current}"]`)
    ) {
      savedTextPopulatedAnnotIdRef.current = null;
      setSavedTextSelectionResetNonce((n) => n + 1);
    }

    if (activeTool !== 'hand' || e.button !== 0) return;
    const vp = viewportRef.current;
    if (!vp) return;

    const linkHitboxEl = target?.closest<HTMLElement>('[data-pdf-link-target-page]');
    const textSpanEl = linkHitboxEl
      ? null
      : target?.closest<HTMLElement>('.pdf-text-layer span[data-text-span]');
    const textLayerEl = textSpanEl?.closest<HTMLElement>('.pdf-text-layer');
    const isStartingOverActiveSelectableText = Boolean(
      !linkHitboxEl &&
        textSpanEl &&
        textLayerEl &&
        !textLayerEl.classList.contains('disabled') &&
        !textLayerEl.classList.contains('annot-hover') &&
        (textLayerEl.getAttribute('data-hand-text-ready') === 'true' ||
          textLayerEl.classList.contains('hand-text-ready') ||
          textLayerEl.classList.contains('selecting') ||
          delegatesRef.current.isHandTextHoverActive)
    );
    if (isStartingOverActiveSelectableText) {
      panStateRef.current = null;
      return;
    }

    const activeSel = window.getSelection();
    if (activeSel && !activeSel.isCollapsed && activeSel.rangeCount > 0) {
      const nodeInTextLayer = (node: Node | null): boolean => {
        if (!node) return false;
        const el =
          node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
        return Boolean(el?.closest('.pdf-text-layer'));
      };
      let inPdfTextLayer =
        nodeInTextLayer(activeSel.anchorNode) || nodeInTextLayer(activeSel.focusNode);
      if (!inPdfTextLayer) {
        for (let i = 0; i < activeSel.rangeCount; i++) {
          const range = activeSel.getRangeAt(i);
          if (
            !range.collapsed &&
            (nodeInTextLayer(range.startContainer) || nodeInTextLayer(range.endContainer))
          ) {
            inPdfTextLayer = true;
            break;
          }
        }
      }
      if (inPdfTextLayer) {
        activeSel.removeAllRanges();
      }
    }

    const pageContainer = target?.closest<HTMLElement>('[data-page-number]');
    const parsedDragPage = pageContainer
      ? Number(pageContainer.getAttribute('data-page-number'))
      : NaN;
    const dragPageNum =
      Number.isFinite(parsedDragPage) && parsedDragPage > 0
        ? parsedDragPage
        : currentPageRef.current;
    const dim = pageDimensions[dragPageNum] || pageDimensions[1] || { width: 612, height: 792 };
    const dragPageWidthPx = pageRefs.current[dragPageNum]?.offsetWidth ?? dim.width * scale;
    const dragPageMaxPan = Math.max(0, (dragPageWidthPx - vp.clientWidth) / 2);
    const isLocalPan =
      Math.abs(globalPanXRef.current) > dragPageMaxPan + 0.5 ||
      localPanByPageRef.current[dragPageNum] !== undefined;
    panStateRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      scrollTop: vp.scrollTop,
      startPanX: isLocalPan
        ? getEffectivePagePanX(dragPageNum, dragPageMaxPan)
        : globalPanXRef.current,
      dragPageNum,
      dragPageMaxPan,
      isLocalPan,
    };
    vp.setAttribute('data-hand-panning', 'true');
    vp.dispatchEvent(new CustomEvent('hez-hand-pan-start'));
  };

  const handleViewportPointerEnter = (e: React.PointerEvent<HTMLDivElement>) => {
    mouseInViewportRef.current = true;
    lastViewportCursorClientRef.current = { clientX: e.clientX, clientY: e.clientY };
  };

  const handleViewportPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    mouseInViewportRef.current = true;
    lastViewportCursorClientRef.current = { clientX: e.clientX, clientY: e.clientY };
    const pan = panStateRef.current;
    if (!pan?.active) return;
    e.preventDefault();
    panPendingPosRef.current = { clientX: e.clientX, clientY: e.clientY };
    if (panRafRef.current !== null) return;
    panRafRef.current = window.requestAnimationFrame(() => {
      panRafRef.current = null;
      const activePan = panStateRef.current;
      const pending = panPendingPosRef.current;
      const vp = viewportRef.current;
      if (!activePan?.active || !pending || !vp) return;
      vp.scrollTop = activePan.scrollTop - (pending.clientY - activePan.startY);
      if (activePan.dragPageMaxPan > 0.5 && Math.abs(pending.clientX - activePan.startX) >= 4) {
        const nextPanX = Math.max(
          -activePan.dragPageMaxPan,
          Math.min(
            activePan.dragPageMaxPan,
            activePan.startPanX - (pending.clientX - activePan.startX)
          )
        );
        if (activePan.isLocalPan) {
          if (localPanByPageRef.current[activePan.dragPageNum] !== nextPanX) {
            localPanByPageRef.current = {
              ...localPanByPageRef.current,
              [activePan.dragPageNum]: nextPanX,
            };
            setLocalPanByPage(localPanByPageRef.current);
            const nowMs = performance.now();
            if (nowMs - lastScrollActivityNotifyRef.current >= 200) {
              lastScrollActivityNotifyRef.current = nowMs;
              pageRenderCache.notifyUserActivity(1200);
            }
            if (!isRestoringViewRef.current && !isHydratingTabRef.current) {
              delegatesRef.current.scheduleDebouncedViewHistoryCapture();
            }
          }
        } else if (nextPanX !== globalPanXRef.current) {
          globalPanXRef.current = nextPanX;
          setGlobalPanX(nextPanX);
          const liveTabId = activeDocTabIdRef.current;
          if (liveTabId) {
            tabScrollMapRef.current[liveTabId] = {
              left: nextPanX,
              top: vp.scrollTop,
            };
          }
          const nowMs = performance.now();
          if (nowMs - lastScrollActivityNotifyRef.current >= 200) {
            lastScrollActivityNotifyRef.current = nowMs;
            pageRenderCache.notifyUserActivity(1200);
          }
          if (!isRestoringViewRef.current && !isHydratingTabRef.current) {
            delegatesRef.current.scheduleDebouncedViewHistoryCapture();
          }
        }
      }
    });
  };

  const handleViewportPointerUp = useCallback(() => {
    const wasActive = Boolean(panStateRef.current?.active);
    panStateRef.current = null;
    panPendingPosRef.current = null;
    if (panRafRef.current !== null) {
      window.cancelAnimationFrame(panRafRef.current);
      panRafRef.current = null;
    }
    const vp = viewportRef.current;
    if (vp && (wasActive || vp.hasAttribute('data-hand-panning'))) {
      vp.removeAttribute('data-hand-panning');
      vp.dispatchEvent(new CustomEvent('hez-hand-pan-end'));
    }
  }, []);

  const handleViewportPointerLeave = () => {
    mouseInViewportRef.current = false;
    handleViewportPointerUp();
  };

  // Prevent accidental text selection from starting mid-drag during an active non-text hand-pan drag
  useEffect(() => {
    const onSelectStart = (e: Event) => {
      if (panStateRef.current?.active) {
        e.preventDefault();
      }
    };
    const onWindowPointerUp = () => {
      if (panStateRef.current?.active) {
        handleViewportPointerUp();
      }
    };
    document.addEventListener('selectstart', onSelectStart);
    window.addEventListener('pointerup', onWindowPointerUp);
    window.addEventListener('pointercancel', onWindowPointerUp);
    return () => {
      document.removeEventListener('selectstart', onSelectStart);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerUp);
    };
  }, [handleViewportPointerUp]);

  // Spring-Loaded Z Inspect Zoom across all tools (Tap <250ms to lock/toggle; Hold >=250ms to peek & restore exact view)
  useEffect(() => {
    const TAP_THRESHOLD_MS = 250;
    const releaseZInspect = (forceRestore: boolean, upEventTimeStamp?: number) => {
      const saved = activeZInspectRef.current;
      if (!saved) return;
      const hasNativeTimestamps =
        typeof upEventTimeStamp === 'number' &&
        Number.isFinite(upEventTimeStamp) &&
        upEventTimeStamp > 0 &&
        typeof saved.downEventTimeStamp === 'number' &&
        Number.isFinite(saved.downEventTimeStamp) &&
        saved.downEventTimeStamp > 0 &&
        upEventTimeStamp >= saved.downEventTimeStamp;
      const heldMs = hasNativeTimestamps
        ? upEventTimeStamp - saved.downEventTimeStamp
        : performance.now() - saved.startedAt;
      activeZInspectRef.current = null;
      setIsInspectPeekActive(false);

      if (forceRestore || heldMs >= TAP_THRESHOLD_MS) {
        pendingZoomAnchorRef.current = null;
        if (scrollRafRef.current !== null) {
          cancelAnimationFrame(scrollRafRef.current);
          scrollRafRef.current = null;
        }
        pendingScrollRestoreRef.current = {
          tabId: activeDocTabIdRef.current || '',
          scrollLeft: saved.prevScrollLeft,
          scrollTop: saved.prevScrollTop,
          prevPage: saved.prevPage,
        };
        isWheelZoomRef.current = false;
        scaleRef.current = saved.prevScale;
        setFitMode(saved.prevFitMode);
        setZoomMode(saved.prevZoomMode);
        setScale(saved.prevScale);
        setRenderScale(saved.prevScale);
      }
      if (!forceRestore) {
        focusViewport();
      }
    };

    const onKeyDownZInspect = (e: KeyboardEvent) => {
      if (
        e.key.toLowerCase() !== 'z' ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.shiftKey
      ) {
        return;
      }
      if (e.repeat) return;
      if (numPages <= 0 || hasBlockingModal) return;

      const targetEl = e.target as HTMLElement | null;
      const activeEl = document.activeElement as HTMLElement | null;
      const isEditable = (el: HTMLElement | null): boolean => {
        if (!el) return false;
        if (el.isContentEditable || Boolean(el.closest('[contenteditable="true"]'))) return true;
        const t = el.tagName;
        return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT';
      };
      if (isEditable(targetEl) || isEditable(activeEl)) return;

      e.preventDefault();

      if (Math.abs(scaleRef.current - inspectScale) <= 0.01) {
        activeZInspectRef.current = null;
        setIsInspectPeekActive(false);
        const saved = lockedInspectReturnRef.current;
        const returnFitMode: FitMode = saved ? saved.prevFitMode : 'fit-width';
        const returnZoomMode: ZoomMode = saved ? saved.prevZoomMode : 'fit-width';
        const minManual = getMinManualScale();
        const returnScale =
          saved && saved.prevScale > 0
            ? Number(Math.max(minManual, Math.min(32.0, saved.prevScale)).toFixed(3))
            : minManual;
        captureViewportCenterZoomAnchor(returnScale, true);
        isWheelZoomRef.current = false;
        scaleRef.current = returnScale;
        setFitMode(returnFitMode);
        setZoomMode(returnZoomMode);
        setScale(returnScale);
        setRenderScale(returnScale);
        focusViewport();
        return;
      }

      const vp = viewportRef.current;
      activeZInspectRef.current = {
        startedAt: performance.now(),
        downEventTimeStamp: e.timeStamp,
        prevScale: scaleRef.current,
        prevFitMode: fitMode,
        prevZoomMode: zoomMode,
        prevScrollLeft: globalPanXRef.current,
        prevScrollTop: vp ? vp.scrollTop : 0,
        prevPage: currentPageRef.current,
      };
      lockedInspectReturnRef.current = {
        prevScale: scaleRef.current,
        prevFitMode: fitMode,
        prevZoomMode: zoomMode,
      };
      setIsInspectPeekActive(true);
      if (mouseInViewportRef.current) {
        captureCursorOrCenterZoomAnchor(inspectScale, true);
      } else {
        captureViewportCenterZoomAnchor(inspectScale, true);
      }
      isWheelZoomRef.current = false;
      scaleRef.current = inspectScale;
      setFitMode('custom');
      setZoomMode('custom');
      setScale(inspectScale);
      setRenderScale(inspectScale);
      focusViewport();
    };

    const onKeyUpZInspect = (e: KeyboardEvent) => {
      if (
        (e.key.toLowerCase() === 'z' || e.code === 'KeyZ') &&
        activeZInspectRef.current !== null
      ) {
        releaseZInspect(false, e.timeStamp);
      }
    };

    const onWindowBlurZInspect = () => {
      if (activeZInspectRef.current !== null) {
        releaseZInspect(true);
      }
    };

    const onVisibilityChangeZInspect = () => {
      if (activeZInspectRef.current !== null) {
        releaseZInspect(true);
      }
    };

    window.addEventListener('keydown', onKeyDownZInspect);
    window.addEventListener('keyup', onKeyUpZInspect);
    window.addEventListener('blur', onWindowBlurZInspect);
    document.addEventListener('visibilitychange', onVisibilityChangeZInspect);
    return () => {
      window.removeEventListener('keydown', onKeyDownZInspect);
      window.removeEventListener('keyup', onKeyUpZInspect);
      window.removeEventListener('blur', onWindowBlurZInspect);
      document.removeEventListener('visibilitychange', onVisibilityChangeZInspect);
    };
  }, [
    inspectScale,
    fitMode,
    zoomMode,
    numPages,
    hasBlockingModal,
    getMinManualScale,
    captureViewportCenterZoomAnchor,
    captureCursorOrCenterZoomAnchor,
    focusViewport,
    activeDocTabIdRef,
    currentPageRef,
    pendingScrollRestoreRef,
  ]);

  return {
    virtualWindow,
    setVirtualWindow,
    virtualWindowRef,
    jumpExpandTimer1Ref,
    pendingJumpTargetRef,
    jumpProgrammaticScrollTopRef,
    fitMode,
    setFitMode,
    zoomMode,
    setZoomMode,
    scale,
    setScale,
    scaleRef,
    renderScale,
    setRenderScale,
    neighborRenderScale,
    isWheelZoomRef,
    inspectZoomSettings,
    handleUpdateInspectZoomSettings,
    inspectScale,
    isInspectPeekActive,
    viewportRef,
    pageRefs,
    pendingZoomAnchorRef,
    globalPanX,
    setGlobalPanX,
    globalPanXRef,
    localPanByPage,
    setLocalPanByPage,
    localPanByPageRef,
    getEffectivePagePanX,
    clearLocalPanByPage,
    viewportSize,
    minScale,
    getMinManualScale,
    clearJumpExpandTimers,
    runJumpExpandStep1,
    handlePrimaryPageRenderComplete,
    captureViewportCenterZoomAnchor,
    captureCursorOrCenterZoomAnchor,
    centerPageHorizontally,
    recalculateFitScale,
    applyZoomMode,
    focusViewport,
    handleInspectZoom,
    handleSetZoomScale,
    handleZoomStep,
    recomputeVirtualWindow,
    syncCurrentPageToViewportCenter,
    handleViewportScroll,
    handleViewportPointerDown,
    handleViewportPointerEnter,
    handleViewportPointerMove,
    handleViewportPointerUp,
    handleViewportPointerLeave,
  };
}
