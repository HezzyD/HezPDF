import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  getUiSnapActiveDragSeams,
  subscribeUiSnapRegistry,
  type UiSnapSeamSegment,
  type UiTouchingEdges,
} from '../utils/uiSnapRegistry';
import { OVERLAY_TIER_Z } from '../utils/uiStacking';

/**
 * Persistent muted accent seam bars rendered inside any snapped floating window
 * without overriding its Tailwind elevation shadow/ring.
 */
export const UiSnapTouchSeams: React.FC<{ touchingEdges: UiTouchingEdges }> = React.memo(
  ({ touchingEdges }) => (
    <>
      {touchingEdges.top && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-40"
        />
      )}
      {touchingEdges.bottom && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-0 left-0 right-0 h-[1.5px] bg-blue-500/60 z-40"
        />
      )}
      {touchingEdges.left && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 bottom-0 left-0 w-[1.5px] bg-blue-500/60 z-40"
        />
      )}
      {touchingEdges.right && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 bottom-0 right-0 w-[1.5px] bg-blue-500/60 z-40"
        />
      )}
    </>
  )
);

UiSnapTouchSeams.displayName = 'UiSnapTouchSeams';

/**
 * Lightweight portal overlay mounted once at the top level of App.tsx.
 * Draws a crisp 2px accent glow strictly along the overlapping 1D segment
 * of any active 0px magnetic seam while dragging a UI panel or modal.
 */
export const UiSnapSeamOverlay: React.FC = React.memo(() => {
  const [seams, setSeams] = useState<UiSnapSeamSegment[]>(() => getUiSnapActiveDragSeams());

  useEffect(() => {
    const sync = () => {
      const next = getUiSnapActiveDragSeams();
      setSeams((prev) => {
        if (prev.length === 0 && next.length === 0) return prev;
        return [...next];
      });
    };
    return subscribeUiSnapRegistry(sync);
  }, []);

  if (seams.length === 0 || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div
      data-ui-snap-seam-overlay="true"
      aria-hidden="true"
      style={{ zIndex: OVERLAY_TIER_Z.TOAST - 10 }}
      className="fixed inset-0 pointer-events-none select-none overflow-hidden"
    >
      {seams.map((seam, idx) => {
        const length = Math.max(0, seam.end - seam.start);
        if (length < 2) return null;
        if (seam.orientation === 'v') {
          return (
            <div
              key={`v-${idx}-${seam.pos}-${seam.start}`}
              style={{
                left: Math.round(seam.pos) - 1,
                top: Math.round(seam.start),
                width: 2,
                height: Math.round(length),
                boxShadow: '0 0 8px 1px rgba(37, 99, 235, 0.75)',
              }}
              className="fixed bg-blue-500 rounded-full"
            />
          );
        }
        return (
          <div
            key={`h-${idx}-${seam.pos}-${seam.start}`}
            style={{
              left: Math.round(seam.start),
              top: Math.round(seam.pos) - 1,
              width: Math.round(length),
              height: 2,
              boxShadow: '0 0 8px 1px rgba(37, 99, 235, 0.75)',
            }}
            className="fixed bg-blue-500 rounded-full"
          />
        );
      })}
    </div>,
    document.body
  );
});

UiSnapSeamOverlay.displayName = 'UiSnapSeamOverlay';
