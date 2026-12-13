import React, { useEffect, useRef, useState } from 'react';
import { GripVertical, X } from 'lucide-react';
import type { SelectAllScopeResult, SelectAllStage } from '../utils/selectAllScope';

interface SelectAllScopePillProps {
  scope: SelectAllScopeResult;
  activeStage: SelectAllStage;
  selectedCount: number;
  zIndex?: number;
  onExpand: (stage: Exclude<SelectAllStage, 'primary'>, ids: string[]) => void;
  onDismiss: () => void;
}

export const SelectAllScopePill: React.FC<SelectAllScopePillProps> = ({
  scope,
  activeStage,
  selectedCount,
  zIndex = 9990,
  onExpand,
  onDismiss,
}) => {
  const pillRef = useRef<HTMLDivElement | null>(null);
  const [dragPos, setDragPos] = useState<{ left: number; top: number } | null>(null);
  const dragSessionRef = useRef<{
    pointerId: number;
    offsetX: number;
    offsetY: number;
  } | null>(null);

  useEffect(() => {
    if (!dragPos) return;
    const handleResize = () => {
      const el = pillRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      setDragPos((prev) => {
        if (!prev) return prev;
        const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
        const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
        return {
          left: Math.max(8, Math.min(maxLeft, prev.left)),
          top: Math.max(8, Math.min(maxTop, prev.top)),
        };
      });
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [dragPos !== null]);

  const handleGripPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button')) return;
    const el = pillRef.current;
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = el.getBoundingClientRect();
    dragSessionRef.current = {
      pointerId: e.pointerId,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
    };
    el.setPointerCapture(e.pointerId);
  };

  const handleGripPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;
    const el = pillRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
    const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
    const nextLeft = Math.max(8, Math.min(maxLeft, e.clientX - session.offsetX));
    const nextTop = Math.max(8, Math.min(maxTop, e.clientY - session.offsetY));
    setDragPos({ left: nextLeft, top: nextTop });
  };

  const handleGripPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;
    dragSessionRef.current = null;
    try {
      pillRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if capture already released
    }
  };

  const formatLabel = (count: number, singular: string, plural: string) =>
    `${count} ${count === 1 ? singular : plural}`;

  const activeSummary = (() => {
    if (activeStage === 'primary') {
      return `${formatLabel(selectedCount, scope.singularLabel, scope.pluralLabel)} on Page ${scope.currentPage}`;
    }
    if (activeStage === 'type-all-pages') {
      return `${formatLabel(selectedCount, scope.singularLabel, scope.pluralLabel)} on all pages`;
    }
    if (activeStage === 'mode-page') {
      return `${formatLabel(selectedCount, scope.modeSingularLabel, scope.modePluralLabel)} on Page ${scope.currentPage}`;
    }
    return `${formatLabel(selectedCount, scope.modeSingularLabel, scope.modePluralLabel)} on all pages`;
  })();

  const actions: Array<{
    stage: Exclude<SelectAllStage, 'primary'>;
    label: string;
    ids: string[];
  }> = [];

  if (scope.filteredType !== null) {
    if (activeStage === 'primary' && scope.allOfTypeAllPagesIds.length > selectedCount) {
      actions.push({
        stage: 'type-all-pages',
        label: `Select all ${scope.allOfTypeAllPagesIds.length} on all pages`,
        ids: scope.allOfTypeAllPagesIds,
      });
    }
    if (activeStage === 'primary' && scope.allInModeOnPageIds.length > selectedCount) {
      actions.push({
        stage: 'mode-page',
        label:
          scope.mode === 'form'
            ? `All ${scope.allInModeOnPageIds.length} fields on page`
            : `All ${scope.allInModeOnPageIds.length} on page`,
        ids: scope.allInModeOnPageIds,
      });
    }
    if (
      (activeStage === 'type-all-pages' ||
        activeStage === 'mode-page' ||
        (activeStage === 'primary' && actions.length === 0)) &&
      scope.allInModeAllPagesIds.length > selectedCount
    ) {
      actions.push({
        stage: 'mode-all-pages',
        label:
          scope.mode === 'form'
            ? `All ${scope.allInModeAllPagesIds.length} fields on all pages`
            : `All ${scope.allInModeAllPagesIds.length} on all pages`,
        ids: scope.allInModeAllPagesIds,
      });
    }
  } else if (activeStage === 'primary' && scope.allInModeAllPagesIds.length > selectedCount) {
    actions.push({
      stage: 'mode-all-pages',
      label: `Select all ${scope.allInModeAllPagesIds.length} on all pages`,
      ids: scope.allInModeAllPagesIds,
    });
  }

  return (
    <div
      ref={pillRef}
      role="status"
      aria-live="polite"
      onPointerDown={handleGripPointerDown}
      onPointerMove={handleGripPointerMove}
      onPointerUp={handleGripPointerUp}
      onPointerCancel={handleGripPointerUp}
      style={{
        zIndex,
        ...(dragPos
          ? { left: `${dragPos.left}px`, top: `${dragPos.top}px` }
          : undefined),
      }}
      className={`fixed ${
        dragPos ? '' : 'bottom-10 right-5'
      } flex items-center gap-1.5 pl-2 pr-1.5 py-1.5 rounded-full bg-slate-900/95 text-slate-100 border border-slate-700/80 shadow-2xl backdrop-blur-sm text-[11.5px] leading-none select-none cursor-grab active:cursor-grabbing`}
    >
      <span
        className="flex items-center text-slate-400 hover:text-slate-200 transition-colors"
        title="Drag to move"
      >
        <GripVertical className="w-3.5 h-3.5" />
      </span>

      <span className="font-medium text-slate-100 whitespace-nowrap pr-0.5">
        {activeSummary}
      </span>

      {actions.length > 0 && (
        <div className="flex items-center gap-1 pl-1.5 border-l border-slate-700/80">
          {actions.map((act) => (
            <button
              key={act.stage}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onExpand(act.stage, act.ids);
              }}
              className="px-2 py-1 rounded-full bg-blue-600/90 hover:bg-blue-500 text-white font-medium text-[11px] whitespace-nowrap transition-colors cursor-pointer"
            >
              {act.label}
            </button>
          ))}
        </div>
      )}

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onDismiss();
        }}
        title="Dismiss"
        aria-label="Dismiss selection scope"
        className="ml-0.5 p-1 rounded-full text-slate-400 hover:text-white hover:bg-slate-700/70 transition-colors cursor-pointer"
      >
        <X className="w-3 h-3" />
      </button>
    </div>
  );
};
