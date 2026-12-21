import React, { useCallback, useEffect, useState } from 'react';
import {
  BackgroundPageCacheProgress,
  BackgroundSanitizeProgress,
  BackgroundSnapIndexProgress,
  MemoryBreakdownSnapshot,
} from '../types/pdf';
import {
  type DesktopHardwareInfo,
  type DesktopRenderEngineStatus,
} from '../utils/desktopBridge';
import { pageRenderCache } from '../utils/pageRenderCache';
import { getSnapIndexProgress, subscribeSnapIndexProgress } from '../utils/snapTargetQueue';
import { BackgroundActivityPill } from './BackgroundActivityPill';

export interface PdfPageErrorBoundaryProps {
  resetKey: string;
  pageNumber: number;
  widthPx: number;
  heightPx: number;
  children: React.ReactNode;
}

export interface PdfPageErrorBoundaryState {
  hasError: boolean;
  retryNonce: number;
  lastResetKey: string;
}

export class PdfPageErrorBoundary extends React.Component<
  PdfPageErrorBoundaryProps,
  PdfPageErrorBoundaryState
> {
  constructor(props: PdfPageErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      retryNonce: 0,
      lastResetKey: props.resetKey,
    };
  }

  static getDerivedStateFromError(): Partial<PdfPageErrorBoundaryState> {
    return { hasError: true };
  }

  static getDerivedStateFromProps(
    nextProps: PdfPageErrorBoundaryProps,
    prevState: PdfPageErrorBoundaryState
  ): Partial<PdfPageErrorBoundaryState> | null {
    if (nextProps.resetKey !== prevState.lastResetKey) {
      return {
        hasError: false,
        lastResetKey: nextProps.resetKey,
      };
    }
    return null;
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`Page ${this.props.pageNumber} render boundary caught error:`, error, info);
  }

  private handleRetry = (): void => {
    this.setState((prev) => ({
      hasError: false,
      retryNonce: prev.retryNonce + 1,
    }));
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div
          style={{ width: this.props.widthPx, height: this.props.heightPx }}
          className="bg-white border border-slate-200 shadow-sm flex flex-col items-center justify-center gap-2.5 p-4 text-center select-none"
        >
          <p className="text-sm font-medium text-slate-700">
            Page {this.props.pageNumber} failed to render
          </p>
          <button
            type="button"
            onClick={this.handleRetry}
            className="px-3 py-1.5 text-xs font-medium rounded bg-blue-600 text-white hover:bg-blue-700 transition-colors cursor-pointer"
          >
            Retry
          </button>
        </div>
      );
    }
    return (
      <React.Fragment key={this.state.retryNonce}>
        {this.props.children}
      </React.Fragment>
    );
  }
}

export interface VirtualizedPagePlaceholderProps {
  tabId: string;
  revision: number;
  pageNumber: number;
  widthPx: number;
  heightPx: number;
}

export const VirtualizedPagePlaceholder = React.memo<VirtualizedPagePlaceholderProps>(
  ({ tabId, revision, pageNumber, widthPx, heightPx }) => {
    const [previewUrl, setPreviewUrl] = useState<string | null>(null);

    // Revoke previous blob URL only after React commits a new src or unmounts the <img>
    useEffect(() => {
      if (!previewUrl) return;
      return () => {
        URL.revokeObjectURL(previewUrl);
      };
    }, [previewUrl]);

    useEffect(() => {
      let cancelled = false;
      let applied = false;

      const applyBlob = (blob: Blob | null): boolean => {
        if (cancelled || applied || !blob || blob.size === 0) return false;
        applied = true;
        const url = URL.createObjectURL(blob);
        setPreviewUrl(url);
        return true;
      };

      const syncBlob = pageRenderCache.getCachedPreviewBlobSync(tabId, revision, pageNumber);
      if (!applyBlob(syncBlob)) {
        setPreviewUrl(null);
        void pageRenderCache.getPreviewBlob(tabId, revision, pageNumber).then((blob) => {
          applyBlob(blob);
        });
      }

      const unsubscribe = pageRenderCache.subscribeCacheProgress((prog) => {
        if (cancelled || applied || prog.tabId !== tabId) return;
        const readyBlob = pageRenderCache.getCachedPreviewBlobSync(tabId, revision, pageNumber);
        if (readyBlob) {
          applyBlob(readyBlob);
        }
      });

      return () => {
        cancelled = true;
        unsubscribe();
      };
    }, [tabId, revision, pageNumber]);

    return (
      <div
        data-pdf-paper="true"
        style={{ width: widthPx, height: heightPx }}
        className="relative bg-white shadow-md border border-slate-300/80 overflow-hidden select-none flex items-center justify-center"
        aria-label={`Page ${pageNumber}`}
      >
        {previewUrl ? (
          <img
            src={previewUrl}
            alt={`Page ${pageNumber}`}
            decoding="async"
            draggable={false}
            onError={() => setPreviewUrl(null)}
            className="w-full h-full block object-contain pointer-events-none select-none"
          />
        ) : (
          <span className="text-xs font-medium text-slate-400">Page {pageNumber}</span>
        )}
      </div>
    );
  }
);

export interface BackgroundActivityPillHostProps {
  activeTabId: string | null;
  hasDocument: boolean;
  sanitizeProgress: BackgroundSanitizeProgress | null;
  saveActivity?: { active: boolean; fileName: string } | null;
  structuralUndoStatus?: string | null;
  isCachePaused?: boolean;
  onToggleCachePaused?: () => void;
  getMemoryBreakdown?: () => MemoryBreakdownSnapshot;
  onResetGpuCrashCap?: () => void;
  manualOpen?: boolean;
  onDismissManual?: () => void;
  hardwareInfo?: DesktopHardwareInfo | null;
  renderEngineStatus?: DesktopRenderEngineStatus | null;
  ramBudgetMode?: 'auto' | 'manual';
  onPopoverOpenChange?: (open: boolean) => void;
}

export const BackgroundActivityPillHost: React.FC<BackgroundActivityPillHostProps> = React.memo(
  ({
    activeTabId,
    hasDocument,
    sanitizeProgress,
    saveActivity = null,
    structuralUndoStatus = null,
    isCachePaused,
    onToggleCachePaused,
    getMemoryBreakdown,
    onResetGpuCrashCap,
    manualOpen = false,
    onDismissManual,
    hardwareInfo = null,
    renderEngineStatus = null,
    ramBudgetMode,
    onPopoverOpenChange,
  }) => {
    const tabKey = activeTabId || 'default';
    const [cacheProgress, setCacheProgress] = useState<BackgroundPageCacheProgress | null>(() =>
      hasDocument ? pageRenderCache.getProgress(tabKey) : null
    );
    const [snapProgress, setSnapProgress] = useState<BackgroundSnapIndexProgress | null>(() =>
      hasDocument ? getSnapIndexProgress(tabKey) : null
    );
    const [memoryBreakdown, setMemoryBreakdown] = useState<MemoryBreakdownSnapshot | null>(() =>
      hasDocument && getMemoryBreakdown ? getMemoryBreakdown() : null
    );

    useEffect(() => {
      if (!hasDocument) {
        setCacheProgress(null);
        setSnapProgress(null);
        setMemoryBreakdown(null);
        return;
      }
      setCacheProgress(pageRenderCache.getProgress(tabKey));
      setSnapProgress(getSnapIndexProgress(tabKey));
      const refreshBreakdown = () => {
        if (getMemoryBreakdown) {
          setMemoryBreakdown(getMemoryBreakdown());
        }
      };
      refreshBreakdown();

      const unsubCache = pageRenderCache.subscribeCacheProgress((prog) => {
        if (prog.tabId === tabKey) {
          setCacheProgress(prog);
          refreshBreakdown();
        }
      });
      const unsubSnap = subscribeSnapIndexProgress((byDoc) => {
        setSnapProgress(byDoc[tabKey] ?? getSnapIndexProgress(tabKey));
        refreshBreakdown();
      });
      const pollId = window.setInterval(refreshBreakdown, 1200);
      return () => {
        unsubCache();
        unsubSnap();
        window.clearInterval(pollId);
      };
    }, [tabKey, hasDocument, getMemoryBreakdown]);

    const handleResetGpuCap = useCallback(() => {
      onResetGpuCrashCap?.();
      if (getMemoryBreakdown) {
        setMemoryBreakdown(getMemoryBreakdown());
      }
    }, [onResetGpuCrashCap, getMemoryBreakdown]);

    return (
      <div className="flex flex-col items-end gap-1.5">
        {structuralUndoStatus && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-auto flex items-center gap-2 px-3 py-1.5 bg-white border border-blue-300 shadow-lg rounded-lg text-[11px] font-semibold text-slate-800 whitespace-nowrap select-none"
          >
            <span
              aria-hidden="true"
              className="w-2.5 h-2.5 rounded-full border-2 border-blue-600 border-t-transparent animate-spin shrink-0"
            />
            <span>{structuralUndoStatus}</span>
          </div>
        )}
        <BackgroundActivityPill
          sanitizeProgress={sanitizeProgress}
          cacheProgress={cacheProgress}
          snapProgress={snapProgress}
          saveActivity={saveActivity}
          memoryBreakdown={memoryBreakdown}
          onResetGpuCrashCap={onResetGpuCrashCap ? handleResetGpuCap : undefined}
          hasDocument={hasDocument}
          isCachePaused={isCachePaused}
          onToggleCachePaused={onToggleCachePaused}
          manualOpen={manualOpen}
          onDismissManual={onDismissManual}
          hardwareInfo={hardwareInfo}
          renderEngineStatus={renderEngineStatus}
          ramBudgetMode={ramBudgetMode}
          onPopoverOpenChange={onPopoverOpenChange}
        />
      </div>
    );
  }
);

BackgroundActivityPillHost.displayName = 'BackgroundActivityPillHost';
