import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Columns, Eraser, Rows } from 'lucide-react';
import { PageTabOrderMode, PdfAnnotation } from '../types/pdf';
import {
  applyTabOrderGroup,
  clearTabOrderGroup,
  computeDefaultBoxStartIndex,
  detectBoxLayoutDimensions,
  snapshotGeometricTabOrder,
  sortFormFieldsByMode,
} from '../utils/formTabOrder';
import { BASE_TIER_Z } from '../utils/uiStacking';

interface FormTabOrderOverlayProps {
  pageNumber: number;
  pageFields: PdfAnnotation[];
  pageTabOrderMode: PageTabOrderMode;
  tabOrderToolActive: boolean;
  showTabNumbers: boolean;
  widthPx: number;
  heightPx: number;
  lastAssignedTabNumber: number | null;
  onChangeLastAssignedTabNumber: (val: number | null) => void;
  onEnsureManualModeAndApply: (
    pageNumber: number,
    updates: Map<string, number | undefined>,
    options?: { skipHistory?: boolean; snapshotBeforeManual?: Map<string, number> }
  ) => void;
  onBeginTabOrderEdit?: () => void;
}

interface ActiveBoxSession {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  selectedIds: string[];
  boxSortMode: 'R' | 'C';
  startIndex: number;
  isMultiRow: boolean;
  isMultiCol: boolean;
  /** Page fields state (with any R/C geometric snapshot already applied) right before this box's edits */
  baselineFields: PdfAnnotation[];
  previousLastAssigned: number | null;
}

interface DragRectState {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  startClientX: number;
  startClientY: number;
  curClientX: number;
  curClientY: number;
}

export const FormTabOrderOverlay: React.FC<FormTabOrderOverlayProps> = ({
  pageNumber,
  pageFields,
  pageTabOrderMode,
  tabOrderToolActive,
  showTabNumbers,
  widthPx,
  heightPx,
  lastAssignedTabNumber,
  onChangeLastAssignedTabNumber,
  onEnsureManualModeAndApply,
  onBeginTabOrderEdit,
}) => {
  const overlayRef = useRef<HTMLDivElement>(null);
  const startInputRef = useRef<HTMLInputElement>(null);
  const [dragRect, setDragRect] = useState<DragRectState | null>(null);
  const [activeBox, setActiveBox] = useState<ActiveBoxSession | null>(null);
  const [startInputText, setStartInputText] = useState<string>('1');

  const shouldRenderBadges = showTabNumbers || tabOrderToolActive;

  // Close live box when exiting Tab Order tool, switching pages, or if mode leaves 'manual'
  useEffect(() => {
    if (!tabOrderToolActive || pageTabOrderMode !== 'manual') {
      setActiveBox(null);
      setDragRect(null);
    }
  }, [tabOrderToolActive, pageTabOrderMode, pageNumber]);

  // If all fields on page were cleared externally (e.g. Clear Page button), close live box
  useEffect(() => {
    if (!activeBox) return;
    if (lastAssignedTabNumber === null && activeBox.selectedIds.length > 0) {
      const anyStillNumbered = pageFields.some(
        (f) =>
          activeBox.selectedIds.includes(f.id) &&
          typeof f.formField?.tabOrderIndex === 'number'
      );
      if (!anyStillNumbered) {
        setActiveBox(null);
      }
    }
  }, [activeBox, lastAssignedTabNumber, pageFields]);

  // Compute displayed badge per field
  const badgeByFieldId = useMemo(() => {
    const map = new Map<string, { label: string; isEnd: boolean }>();
    if (!shouldRenderBadges || pageFields.length === 0) return map;

    if (pageTabOrderMode === 'R' || pageTabOrderMode === 'C') {
      const sorted = sortFormFieldsByMode(pageFields, pageTabOrderMode);
      sorted.forEach((f, idx) => {
        map.set(f.id, { label: String(idx + 1), isEnd: false });
      });
    } else {
      for (const f of pageFields) {
        const idx = f.formField?.tabOrderIndex;
        if (typeof idx === 'number' && Number.isFinite(idx) && idx > 0) {
          map.set(f.id, { label: String(Math.floor(idx)), isEnd: false });
        } else {
          map.set(f.id, { label: 'End', isEnd: true });
        }
      }
    }
    return map;
  }, [shouldRenderBadges, pageFields, pageTabOrderMode]);

  const applyLiveBoxUpdate = useCallback(
    (
      session: ActiveBoxSession,
      nextStart: number,
      nextSortMode: 'R' | 'C',
      options?: { skipHistory?: boolean; snapshotBeforeManual?: Map<string, number> }
    ) => {
      const selectedSet = new Set(session.selectedIds);
      const selectedFieldObjs = session.baselineFields.filter((f) => selectedSet.has(f.id));
      const orderedSelectedIds = sortFormFieldsByMode(selectedFieldObjs, nextSortMode).map(
        (f) => f.id
      );
      const { updates, lastAssigned } = applyTabOrderGroup(
        session.baselineFields,
        orderedSelectedIds,
        nextStart
      );
      onEnsureManualModeAndApply(pageNumber, updates, options);
      onChangeLastAssignedTabNumber(lastAssigned);
    },
    [onChangeLastAssignedTabNumber, onEnsureManualModeAndApply, pageNumber]
  );

  const handleClearActiveBox = useCallback(() => {
    if (!activeBox) return;
    const updates = clearTabOrderGroup(activeBox.baselineFields, activeBox.selectedIds);
    onEnsureManualModeAndApply(pageNumber, updates, { skipHistory: true });
    onChangeLastAssignedTabNumber(activeBox.previousLastAssigned);
    setActiveBox(null);
  }, [activeBox, onChangeLastAssignedTabNumber, onEnsureManualModeAndApply, pageNumber]);

  const handleStartNumberChange = useCallback(
    (rawVal: string) => {
      setStartInputText(rawVal);
      if (!activeBox) return;
      const parsed = parseInt(rawVal.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1) return;
      const nextSession: ActiveBoxSession = {
        ...activeBox,
        startIndex: parsed,
      };
      setActiveBox(nextSession);
      applyLiveBoxUpdate(nextSession, parsed, nextSession.boxSortMode, { skipHistory: true });
    },
    [activeBox, applyLiveBoxUpdate]
  );

  const handleSelectBoxDirection = useCallback(
    (nextDir: 'R' | 'C') => {
      if (!activeBox || activeBox.boxSortMode === nextDir) return;
      const nextSession: ActiveBoxSession = {
        ...activeBox,
        boxSortMode: nextDir,
      };
      setActiveBox(nextSession);
      applyLiveBoxUpdate(nextSession, nextSession.startIndex, nextDir, { skipHistory: true });
    },
    [activeBox, applyLiveBoxUpdate]
  );

  // Keyboard shortcuts while live box is open: Delete/Backspace -> Clear (End), Escape -> Done/Close
  useEffect(() => {
    if (!tabOrderToolActive || !activeBox) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTypingInInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setActiveBox(null);
        return;
      }

      if (!isTypingInInput && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        e.stopPropagation();
        handleClearActiveBox();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [activeBox, handleClearActiveBox, tabOrderToolActive]);

  const toNormalized = useCallback(
    (clientX: number, clientY: number) => {
      const rect = overlayRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        return { nx: 0, ny: 0 };
      }
      const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      return { nx, ny };
    },
    []
  );

  const openBoxForFields = useCallback(
    (selectedFields: PdfAnnotation[], boxRect: { minX: number; minY: number; maxX: number; maxY: number }) => {
      if (selectedFields.length === 0) {
        setActiveBox(null);
        return;
      }

      // If page is currently in geometric 'R' or 'C' mode, snapshot existing geometric order first
      let snapshotBeforeManual: Map<string, number> | undefined;
      let baselineFields: PdfAnnotation[];
      if (pageTabOrderMode !== 'manual') {
        snapshotBeforeManual = snapshotGeometricTabOrder(pageFields, pageTabOrderMode);
        baselineFields = pageFields.map((f) => ({
          ...f,
          formField: {
            ...(f.formField || {}),
            tabOrderIndex: snapshotBeforeManual?.get(f.id),
          },
        }));
      } else {
        baselineFields = pageFields;
      }

      const selectedIds = selectedFields.map((f) => f.id);
      const dims = detectBoxLayoutDimensions(selectedFields);
      const boxSortMode: 'R' | 'C' = 'R';
      const defaultStart = computeDefaultBoxStartIndex(
        baselineFields,
        selectedIds,
        boxRect.minY,
        lastAssignedTabNumber
      );

      // Record a single undo snapshot for this box/click interaction
      onBeginTabOrderEdit?.();

      const session: ActiveBoxSession = {
        minX: boxRect.minX,
        minY: boxRect.minY,
        maxX: boxRect.maxX,
        maxY: boxRect.maxY,
        selectedIds,
        boxSortMode,
        startIndex: defaultStart,
        isMultiRow: dims.isMultiRow,
        isMultiCol: dims.isMultiCol,
        baselineFields,
        previousLastAssigned: lastAssignedTabNumber,
      };

      setActiveBox(session);
      setStartInputText(String(defaultStart));
      applyLiveBoxUpdate(session, defaultStart, boxSortMode, {
        skipHistory: true,
        snapshotBeforeManual,
      });
    },
    [
      applyLiveBoxUpdate,
      lastAssignedTabNumber,
      onBeginTabOrderEdit,
      pageFields,
      pageTabOrderMode,
    ]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!tabOrderToolActive || e.button !== 0) return;
    // Ignore clicks on the floating toolbar itself
    if ((e.target as HTMLElement)?.closest('[data-tab-order-toolbar="true"]')) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const { nx, ny } = toNormalized(e.clientX, e.clientY);
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragRect({
      startX: nx,
      startY: ny,
      curX: nx,
      curY: ny,
      startClientX: e.clientX,
      startClientY: e.clientY,
      curClientX: e.clientX,
      curClientY: e.clientY,
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRect) return;
    e.preventDefault();
    e.stopPropagation();
    const { nx, ny } = toNormalized(e.clientX, e.clientY);
    setDragRect((prev) =>
      prev
        ? {
            ...prev,
            curX: nx,
            curY: ny,
            curClientX: e.clientX,
            curClientY: e.clientY,
          }
        : null
    );
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRect) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }

    const dxPx = Math.abs(dragRect.curClientX - dragRect.startClientX);
    const dyPx = Math.abs(dragRect.curClientY - dragRect.startClientY);
    const isClick = dxPx < 5 && dyPx < 5;

    const finalDrag = dragRect;
    setDragRect(null);

    if (isClick) {
      // Single click: hit-test form field under cursor (prefer smallest area on overlap)
      const hits = pageFields
        .filter(
          (f) =>
            finalDrag.startX >= f.x &&
            finalDrag.startX <= f.x + f.width &&
            finalDrag.startY >= f.y &&
            finalDrag.startY <= f.y + f.height
        )
        .sort((a, b) => a.width * a.height - b.width * b.height);

      if (hits.length > 0) {
        const hit = hits[0];
        openBoxForFields([hit], {
          minX: hit.x,
          minY: hit.y,
          maxX: hit.x + hit.width,
          maxY: hit.y + hit.height,
        });
      } else {
        setActiveBox(null);
      }
      return;
    }

    const minX = Math.min(finalDrag.startX, finalDrag.curX);
    const minY = Math.min(finalDrag.startY, finalDrag.curY);
    const maxX = Math.max(finalDrag.startX, finalDrag.curX);
    const maxY = Math.max(finalDrag.startY, finalDrag.curY);

    const intersecting = pageFields.filter(
      (f) => f.x <= maxX && f.x + f.width >= minX && f.y <= maxY && f.y + f.height >= minY
    );

    if (intersecting.length === 0) {
      setActiveBox(null);
      return;
    }

    openBoxForFields(intersecting, { minX, minY, maxX, maxY });
  };

  if (!shouldRenderBadges && !tabOrderToolActive) return null;

  const activeSelectedSet = activeBox ? new Set(activeBox.selectedIds) : null;

  // Compute floating toolbar anchor position for active live box
  const toolbarStyle: React.CSSProperties | undefined = activeBox
    ? (() => {
        const boxLeftPx = activeBox.minX * widthPx;
        const boxTopPx = activeBox.minY * heightPx;
        const boxBottomPx = activeBox.maxY * heightPx;
        const placeBelow = boxTopPx < 44;
        const clampedLeft = Math.max(6, Math.min(Math.max(6, widthPx - 280), boxLeftPx));
        return {
          left: `${clampedLeft}px`,
          top: placeBelow ? `${Math.min(heightPx - 36, boxBottomPx + 6)}px` : `${Math.max(4, boxTopPx - 36)}px`,
        };
      })()
    : undefined;

  return (
    <div
      ref={overlayRef}
      onPointerDown={tabOrderToolActive ? handlePointerDown : undefined}
      onPointerMove={tabOrderToolActive ? handlePointerMove : undefined}
      onPointerUp={tabOrderToolActive ? handlePointerUp : undefined}
      className={`absolute inset-0 select-none ${
        tabOrderToolActive ? 'pointer-events-auto cursor-crosshair' : 'pointer-events-none'
      }`}
      style={{ zIndex: BASE_TIER_Z.CANVAS.ANNOTATION_HANDLE + 5 }}
    >
      {/* Tab Order Corner Badges on every form field */}
      {shouldRenderBadges &&
        pageFields.map((field) => {
          const badge = badgeByFieldId.get(field.id);
          if (!badge) return null;
          const xPx = field.x * widthPx;
          const yPx = field.y * heightPx;
          const fieldWidthPx = field.width * widthPx;
          const fieldHeightPx = field.height * heightPx;
          const isCompactField =
            field.type === 'form-checkbox' ||
            field.type === 'form-radio' ||
            fieldWidthPx < 24 ||
            fieldHeightPx < 24;
          const flipBelow = yPx < 22;
          const badgeEstWidth = badge.isEnd || badge.label.length >= 3 ? 28 : badge.label.length >= 2 ? 22 : 18;
          let badgeLeftPx: number;
          let badgeTopPx: number;
          if (isCompactField) {
            // Place just outside the top-left corner so it never covers the checkbox/radio box or mark
            if (!flipBelow) {
              badgeLeftPx = Math.max(0, xPx - 2);
              badgeTopPx = Math.max(0, yPx - 19);
            } else if (xPx >= badgeEstWidth + 3) {
              badgeLeftPx = Math.max(0, xPx - badgeEstWidth - 3);
              badgeTopPx = Math.max(0, yPx);
            } else {
              badgeLeftPx = Math.max(0, xPx);
              badgeTopPx = yPx + fieldHeightPx + 3;
            }
          } else {
            // Standard field: align on same row as field-name pill (above field, or below if near top edge)
            badgeLeftPx = Math.max(0, xPx);
            badgeTopPx = flipBelow ? yPx + fieldHeightPx + 3 : Math.max(0, yPx - 19);
          }
          const isInLiveBox = Boolean(activeSelectedSet?.has(field.id));
          return (
            <div
              key={`tab-badge-${field.id}`}
              title={
                badge.isEnd
                  ? "Unassigned — automatically pushed to the end of this page's tab order"
                  : `Tab Order #${badge.label}`
              }
              className={`absolute flex items-center justify-center rounded px-1 min-w-[18px] h-[16px] text-[10px] font-bold leading-none tracking-tight shadow-xs border ${
                tabOrderToolActive ? 'pointer-events-none' : 'pointer-events-auto cursor-default'
              } ${
                badge.isEnd
                  ? 'bg-slate-200/95 text-slate-600 border-slate-400/80'
                  : isInLiveBox
                  ? 'bg-emerald-600 text-white border-white ring-2 ring-emerald-400/70'
                  : 'bg-indigo-600 text-white border-white/90'
              }`}
              style={{
                left: `${badgeLeftPx}px`,
                top: `${badgeTopPx}px`,
              }}
            >
              {badge.label}
            </div>
          );
        })}

      {/* Live drag marquee */}
      {dragRect && (
        <div
          className="absolute pointer-events-none border-2 border-indigo-500 bg-indigo-500/12 rounded-[2px]"
          style={{
            left: `${Math.min(dragRect.startX, dragRect.curX) * widthPx}px`,
            top: `${Math.min(dragRect.startY, dragRect.curY) * heightPx}px`,
            width: `${Math.abs(dragRect.curX - dragRect.startX) * widthPx}px`,
            height: `${Math.abs(dragRect.curY - dragRect.startY) * heightPx}px`,
          }}
        />
      )}

      {/* Active live bounding box + compact floating toolbar */}
      {tabOrderToolActive && activeBox && (
        <>
          <div
            className="absolute pointer-events-none border-2 border-emerald-500 bg-emerald-500/10 rounded-[3px] shadow-xs"
            style={{
              left: `${activeBox.minX * widthPx}px`,
              top: `${activeBox.minY * heightPx}px`,
              width: `${Math.max(8, (activeBox.maxX - activeBox.minX) * widthPx)}px`,
              height: `${Math.max(8, (activeBox.maxY - activeBox.minY) * heightPx)}px`,
            }}
          />

          <div
            data-tab-order-toolbar="true"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            style={toolbarStyle}
            className="absolute pointer-events-auto flex items-center gap-1.5 px-2 py-1 rounded-md bg-slate-900/95 text-white border border-slate-700 shadow-lg text-[11px] whitespace-nowrap"
          >
            <span className="text-[10px] font-medium text-slate-300 pr-0.5">
              {activeBox.selectedIds.length}{' '}
              {activeBox.selectedIds.length === 1 ? 'field' : 'fields'}
            </span>

            <label className="flex items-center gap-1 text-[10px] font-medium text-slate-200">
              <span>Start #</span>
              <input
                ref={startInputRef}
                type="number"
                min={1}
                step={1}
                value={startInputText}
                onChange={(e) => handleStartNumberChange(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter' || e.key === 'Escape') {
                    setActiveBox(null);
                  }
                }}
                className="w-11 h-[20px] px-1 text-[11px] font-mono font-semibold text-slate-900 bg-white rounded border border-slate-300 focus:outline-none focus:ring-1 focus:ring-emerald-400"
              />
            </label>

            {activeBox.selectedIds.length > 1 && (
              <div
                role="group"
                aria-label="Selection sort direction"
                className="inline-flex items-center rounded bg-slate-800 border border-slate-600 p-0.5 gap-0.5"
              >
                <button
                  type="button"
                  aria-pressed={activeBox.boxSortMode === 'R'}
                  onClick={() => handleSelectBoxDirection('R')}
                  title="Order selected fields by Row (left-to-right, top-to-bottom)"
                  className={`inline-flex items-center gap-1 h-[18px] px-1.5 rounded text-[10px] font-semibold cursor-pointer transition-colors ${
                    activeBox.boxSortMode === 'R'
                      ? 'bg-blue-600 text-white shadow-2xs'
                      : 'text-slate-300 hover:bg-slate-700 hover:text-white'
                  }`}
                >
                  <Rows className="w-3 h-3 shrink-0" />
                  <span>Row</span>
                </button>
                <button
                  type="button"
                  aria-pressed={activeBox.boxSortMode === 'C'}
                  onClick={() => handleSelectBoxDirection('C')}
                  title="Order selected fields by Column (top-to-bottom, left-to-right)"
                  className={`inline-flex items-center gap-1 h-[18px] px-1.5 rounded text-[10px] font-semibold cursor-pointer transition-colors ${
                    activeBox.boxSortMode === 'C'
                      ? 'bg-blue-600 text-white shadow-2xs'
                      : 'text-slate-300 hover:bg-slate-700 hover:text-white'
                  }`}
                >
                  <Columns className="w-3 h-3 shrink-0" />
                  <span>Column</span>
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={handleClearActiveBox}
              title="Clear selected field(s) to End of tab order (Delete / Backspace)"
              className="inline-flex items-center gap-1 h-[20px] px-1.5 rounded bg-slate-800 hover:bg-rose-600 border border-slate-600 hover:border-rose-500 text-[10px] font-medium text-slate-200 hover:text-white cursor-pointer transition-colors"
            >
              <Eraser className="w-3 h-3" />
              <span>Clear (End)</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveBox(null)}
              title="Finish this selection (Esc)"
              className="inline-flex items-center gap-0.5 h-[20px] px-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-[10px] font-semibold text-white cursor-pointer transition-colors"
            >
              <Check className="w-3 h-3" />
              <span>Done</span>
            </button>
          </div>
        </>
      )}
    </div>
  );
};
