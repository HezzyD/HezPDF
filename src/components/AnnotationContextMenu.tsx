import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Check,
  Copy,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { type LayerDirection, type PdfAnnotation } from '../types/pdf';
import { type AnnotationContextMenuState } from '../hooks/useAnnotationActions';
import { formatToolOrTypeLabel, isFormFieldType } from '../utils/styleCapabilities';

export interface OverlapHoverPreview {
  targetId: string;
  mode: 'replace' | 'toggle';
}

interface AnnotationContextMenuProps {
  contextMenu: AnnotationContextMenuState;
  zIndex: number;
  bringToFront: () => void;
  activeIsReadOnly: boolean;
  viewMode: string;
  selectedAnnotationIds: string[];
  selectedAnnotations: PdfAnnotation[];
  onSelectAnnotations: (ids: string[]) => void;
  onCopy: () => void;
  onOpenProperties: (annotId: string) => void;
  onReorderSelected: (direction: LayerDirection) => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: (ids: string[]) => void;
  onHoverPreviewChange: (preview: OverlapHoverPreview | null) => void;
  onClose: () => void;
}

export const AnnotationContextMenu: React.FC<AnnotationContextMenuProps> = ({
  contextMenu,
  zIndex,
  bringToFront,
  activeIsReadOnly,
  viewMode,
  selectedAnnotationIds,
  selectedAnnotations,
  onSelectAnnotations,
  onCopy,
  onOpenProperties,
  onReorderSelected,
  onDuplicateSelected,
  onDeleteSelected,
  onHoverPreviewChange,
  onClose,
}) => {
  const [hoveredRow, setHoveredRow] = useState<{
    id: string;
    zone: 'checkbox' | 'body';
  } | null>(null);
  const [modKeyHeld, setModKeyHeld] = useState<boolean>(false);

  // Sync Ctrl / Cmd modifier key state live while the context menu is open
  useEffect(() => {
    const syncMod = (e: KeyboardEvent) => {
      setModKeyHeld(e.ctrlKey || e.metaKey);
    };
    const clearMod = () => setModKeyHeld(false);
    window.addEventListener('keydown', syncMod);
    window.addEventListener('keyup', syncMod);
    window.addEventListener('blur', clearMod);
    return () => {
      window.removeEventListener('keydown', syncMod);
      window.removeEventListener('keyup', syncMod);
      window.removeEventListener('blur', clearMod);
    };
  }, []);

  // Propagate hovered row + replace/toggle mode to canvas; always clear on unmount
  useEffect(() => {
    if (!hoveredRow) {
      onHoverPreviewChange(null);
      return;
    }
    const mode: 'replace' | 'toggle' =
      hoveredRow.zone === 'body' && !modKeyHeld ? 'replace' : 'toggle';
    onHoverPreviewChange({ targetId: hoveredRow.id, mode });
  }, [hoveredRow, modKeyHeld, onHoverPreviewChange]);

  useEffect(() => {
    return () => {
      onHoverPreviewChange(null);
    };
  }, [onHoverPreviewChange]);

  const overlappingStack = contextMenu.overlappingStack ?? [];
  const hasOverlappingStack = overlappingStack.length >= 2;

  const selectedIdSet = useMemo(() => new Set(selectedAnnotationIds), [selectedAnnotationIds]);
  const stackIdSet = useMemo(
    () => new Set(overlappingStack.map((item) => item.id)),
    [overlappingStack]
  );

  const selectedCount = selectedAnnotationIds.length;
  const noSelection = selectedCount === 0;
  const countSuffix = selectedCount > 1 ? ` (${selectedCount})` : '';

  const elsewhereSelectedCount = useMemo(
    () => selectedAnnotationIds.filter((id) => !stackIdSet.has(id)).length,
    [selectedAnnotationIds, stackIdSet]
  );

  const headerLabel = useMemo(() => {
    if (selectedCount === 0) return 'No selection';
    if (selectedCount > 1) return `${selectedCount} annotations`;
    const single = selectedAnnotations[0];
    if (!single) return contextMenu.typeLabel;
    if (single.type === 'image-stamp' && single.imageDataUrl) {
      return 'Snapshot / Image';
    }
    return formatToolOrTypeLabel(single.type);
  }, [selectedCount, selectedAnnotations, contextMenu.typeLabel]);

  const allSelectedAreFormFields =
    selectedAnnotations.length > 0 &&
    selectedAnnotations.every((a) => isFormFieldType(a.type));
  const singleSelectedFormField =
    viewMode === 'form' &&
    selectedAnnotations.length === 1 &&
    isFormFieldType(selectedAnnotations[0].type)
      ? selectedAnnotations[0]
      : null;

  const toggleItemSelection = (id: string) => {
    if (selectedIdSet.has(id)) {
      onSelectAnnotations(selectedAnnotationIds.filter((existingId) => existingId !== id));
    } else {
      onSelectAnnotations([...selectedAnnotationIds, id]);
    }
  };

  const disabledBtnClass = 'opacity-40 cursor-not-allowed';

  return (
    <div
      onPointerDownCapture={bringToFront}
      onMouseDown={(e) => e.stopPropagation()}
      onMouseMove={(e) => {
        const nextMod = e.ctrlKey || e.metaKey;
        if (nextMod !== modKeyHeld) setModKeyHeld(nextMod);
      }}
      style={{ left: contextMenu.x, top: contextMenu.y, zIndex }}
      className={`fixed ${
        hasOverlappingStack ? 'w-64' : 'w-52'
      } bg-white border border-slate-200 rounded-md shadow-xl py-1 text-xs text-slate-800 select-none`}
    >
      <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400 border-b border-slate-100 truncate">
        {headerLabel}
      </div>

      {activeIsReadOnly ? (
        <button
          type="button"
          disabled={noSelection}
          onClick={() => {
            if (noSelection) return;
            onCopy();
            onClose();
          }}
          className={`w-full px-3 py-1.5 flex items-center gap-2 text-left font-medium ${
            noSelection ? disabledBtnClass : 'hover:bg-blue-50 hover:text-blue-700'
          }`}
        >
          <Copy className="w-3.5 h-3.5 shrink-0" />
          <span>Copy{countSuffix}</span>
        </button>
      ) : (
        <>
          {viewMode === 'form' && allSelectedAreFormFields && (
            <>
              <button
                type="button"
                disabled={noSelection}
                onClick={() => {
                  if (noSelection) return;
                  onCopy();
                  onClose();
                }}
                className={`w-full px-3 py-1.5 flex items-center gap-2 text-left font-medium ${
                  noSelection ? disabledBtnClass : 'hover:bg-blue-50 hover:text-blue-700'
                }`}
              >
                <Copy className="w-3.5 h-3.5 shrink-0" />
                <span>Copy{countSuffix}</span>
              </button>
              {singleSelectedFormField && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenProperties(singleSelectedFormField.id);
                    onClose();
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-blue-50 hover:text-blue-700 text-left font-medium"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                  <span>Properties...</span>
                </button>
              )}
              <div className="my-1 border-t border-slate-100" />
            </>
          )}

          <button
            type="button"
            disabled={noSelection}
            onClick={() => {
              if (noSelection) return;
              onReorderSelected('front');
            }}
            className={`w-full px-3 py-1.5 flex items-center gap-2 text-left ${
              noSelection ? disabledBtnClass : 'hover:bg-blue-50 hover:text-blue-700'
            }`}
          >
            <ArrowUpToLine className="w-3.5 h-3.5 shrink-0" />
            <span>Bring to Front{countSuffix}</span>
          </button>
          <button
            type="button"
            disabled={noSelection}
            onClick={() => {
              if (noSelection) return;
              onReorderSelected('forward');
            }}
            className={`w-full px-3 py-1.5 flex items-center gap-2 text-left ${
              noSelection ? disabledBtnClass : 'hover:bg-blue-50 hover:text-blue-700'
            }`}
          >
            <ArrowUp className="w-3.5 h-3.5 shrink-0" />
            <span>Move Up{countSuffix}</span>
          </button>
          <button
            type="button"
            disabled={noSelection}
            onClick={() => {
              if (noSelection) return;
              onReorderSelected('backward');
            }}
            className={`w-full px-3 py-1.5 flex items-center gap-2 text-left ${
              noSelection ? disabledBtnClass : 'hover:bg-blue-50 hover:text-blue-700'
            }`}
          >
            <ArrowDown className="w-3.5 h-3.5 shrink-0" />
            <span>Move Down{countSuffix}</span>
          </button>
          <button
            type="button"
            disabled={noSelection}
            onClick={() => {
              if (noSelection) return;
              onReorderSelected('back');
            }}
            className={`w-full px-3 py-1.5 flex items-center gap-2 text-left ${
              noSelection ? disabledBtnClass : 'hover:bg-blue-50 hover:text-blue-700'
            }`}
          >
            <ArrowDownToLine className="w-3.5 h-3.5 shrink-0" />
            <span>Send to Bottom{countSuffix}</span>
          </button>

          <div className="my-1 border-t border-slate-100" />

          <button
            type="button"
            disabled={noSelection}
            onClick={() => {
              if (noSelection) return;
              onDuplicateSelected();
              onClose();
            }}
            className={`w-full px-3 py-1.5 flex items-center gap-2 text-left ${
              noSelection ? disabledBtnClass : 'hover:bg-slate-100'
            }`}
          >
            <Copy className="w-3.5 h-3.5 shrink-0" />
            <span>Duplicate{countSuffix}</span>
          </button>
          <button
            type="button"
            disabled={noSelection}
            onClick={() => {
              if (noSelection) return;
              onDeleteSelected(selectedAnnotationIds);
              onClose();
            }}
            className={`w-full px-3 py-1.5 flex items-center gap-2 text-left ${
              noSelection ? disabledBtnClass : 'text-red-600 hover:bg-red-50'
            }`}
          >
            <Trash2 className="w-3.5 h-3.5 shrink-0" />
            <span>Delete{countSuffix}</span>
          </button>
        </>
      )}

      {hasOverlappingStack && (
        <>
          <div className="my-1 border-t border-slate-100" />
          <div className="px-3 py-1 flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Select Overlapping
            </span>
            {elsewhereSelectedCount > 0 && (
              <span
                title={`${elsewhereSelectedCount} additional selected annotation${
                  elsewhereSelectedCount === 1 ? '' : 's'
                } elsewhere`}
                className="text-[10px] font-medium text-slate-400 tabular-nums shrink-0"
              >
                +{elsewhereSelectedCount} elsewhere
              </span>
            )}
          </div>
          <div
            className="max-h-48 overflow-y-auto"
            onMouseLeave={() => setHoveredRow(null)}
          >
            {overlappingStack.map((item, idx) => {
              const isChecked = selectedIdSet.has(item.id);
              const isTop = idx === 0;
              const isBottom = idx === overlappingStack.length - 1;
              const isHoveringThisCheckbox =
                hoveredRow?.id === item.id && hoveredRow.zone === 'checkbox';
              const isHoveringThisBody =
                hoveredRow?.id === item.id && hoveredRow.zone === 'body';
              const isHoveringOtherBodyPlain =
                hoveredRow !== null &&
                hoveredRow.zone === 'body' &&
                hoveredRow.id !== item.id &&
                !modKeyHeld;

              let checkboxBoxClass =
                'w-3.5 h-3.5 rounded-[3px] border flex items-center justify-center shrink-0 transition-all';
              let showSolidCheck = false;
              let showPreviewCheck = false;

              if (isHoveringThisCheckbox) {
                if (isChecked) {
                  checkboxBoxClass +=
                    ' bg-blue-600 border-blue-600 text-white ring-2 ring-blue-400/70';
                  showSolidCheck = true;
                } else {
                  checkboxBoxClass +=
                    ' bg-blue-50 border-blue-400 ring-2 ring-blue-400/70';
                }
              } else if (isHoveringThisBody && !modKeyHeld) {
                if (isChecked) {
                  checkboxBoxClass += ' bg-blue-600 border-blue-600 text-white';
                  showSolidCheck = true;
                } else {
                  checkboxBoxClass += ' bg-blue-100 border-blue-400 text-blue-600';
                  showPreviewCheck = true;
                }
              } else if (isHoveringThisBody && modKeyHeld) {
                if (isChecked) {
                  checkboxBoxClass += ' bg-blue-600 border-blue-600 text-white opacity-35';
                  showSolidCheck = true;
                } else {
                  checkboxBoxClass += ' bg-blue-100 border-blue-400 text-blue-600';
                  showPreviewCheck = true;
                }
              } else if (isHoveringOtherBodyPlain && isChecked) {
                checkboxBoxClass += ' bg-blue-600 border-blue-600 text-white opacity-30';
                showSolidCheck = true;
              } else if (isChecked) {
                checkboxBoxClass += ' bg-blue-600 border-blue-600 text-white';
                showSolidCheck = true;
              } else {
                checkboxBoxClass += ' bg-white border-slate-300';
              }

              const rowBgClass = isHoveringThisBody
                ? 'bg-blue-50 text-blue-700'
                : isHoveringThisCheckbox
                ? 'bg-slate-50 text-slate-900'
                : 'text-slate-800';

              return (
                <div
                  key={item.id}
                  title={item.label}
                  className={`w-full flex items-center transition-colors ${rowBgClass}`}
                >
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={isChecked}
                    aria-label={`${isChecked ? 'Deselect' : 'Select'} ${item.label}`}
                    title={
                      isChecked
                        ? 'Uncheck to remove from selection (keeps menu open)'
                        : 'Check to add to selection (keeps menu open)'
                    }
                    onMouseEnter={() => setHoveredRow({ id: item.id, zone: 'checkbox' })}
                    onMouseMove={(e) => {
                      setModKeyHeld(e.ctrlKey || e.metaKey);
                      setHoveredRow((prev) =>
                        prev?.id === item.id && prev.zone === 'checkbox'
                          ? prev
                          : { id: item.id, zone: 'checkbox' }
                      );
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      setHoveredRow(null);
                      onHoverPreviewChange(null);
                      toggleItemSelection(item.id);
                    }}
                    className="pl-2.5 pr-1.5 py-1.5 flex items-center justify-center shrink-0 cursor-pointer"
                  >
                    <span className={checkboxBoxClass}>
                      {showSolidCheck && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                      {showPreviewCheck && (
                        <Check className="w-2.5 h-2.5 stroke-[3] opacity-75" />
                      )}
                    </span>
                  </button>

                  <button
                    type="button"
                    onMouseEnter={() => setHoveredRow({ id: item.id, zone: 'body' })}
                    onMouseMove={(e) => {
                      setModKeyHeld(e.ctrlKey || e.metaKey);
                      setHoveredRow((prev) =>
                        prev?.id === item.id && prev.zone === 'body'
                          ? prev
                          : { id: item.id, zone: 'body' }
                      );
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      setHoveredRow(null);
                      onHoverPreviewChange(null);
                      if (e.ctrlKey || e.metaKey) {
                        toggleItemSelection(item.id);
                      } else {
                        onSelectAnnotations([item.id]);
                      }
                      onClose();
                    }}
                    className="flex-1 min-w-0 pr-2.5 py-1.5 flex items-center justify-between gap-1.5 text-left cursor-pointer"
                  >
                    <span className="truncate">{item.label}</span>
                    {(isTop || isBottom) && (
                      <span className="px-1 py-0 rounded bg-slate-100 text-slate-500 text-[9px] font-medium leading-[14px] shrink-0">
                        {isTop ? 'Top' : 'Bottom'}
                      </span>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
};
