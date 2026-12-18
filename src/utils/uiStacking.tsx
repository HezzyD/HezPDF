import React, {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

/**
 * Centralized Three-Tier UI Stacking Hierarchy for HezPDF
 *
 * Tier 1 — Base Tier: Document workspace, drop-zone, PDF pages, text/OCR/search layers,
 *          placed PdfAnnotation items (preserving their annotations[] / reorderAnnotations order),
 *          and canvas snap/placement visuals.
 * Tier 2 — Toolbar Tier: Top header / document tab strip and RibbonToolbar.
 * Tier 3 — Overlay Tier: Menus, dropdowns, popovers, drawers, floating widgets, and modals
 *          with dynamic open-order & pointer-focus stacking (cleanly bounded via unmount cleanup).
 */

export const BASE_TIER_Z = {
  /** Root <main> document workspace stacking context */
  WORKSPACE_ROOT: 10,
  /** Page-internal z-indices inside an isolated PdfPageCanvas stacking context */
  CANVAS: {
    RASTER: 0,
    SEARCH_MATCH: 5,
    OCR_BLOCK: 6,
    TEXT_LAYER: 10,
    /** Internal PDF /Link hitbox layer (above text spans, below user annotations) */
    LINK_LAYER: 12,
    /** Vector PdfAnnotation layer (preserves annotations[] / reorderAnnotations order) */
    VECTOR_ANNOTATIONS: 15,
    /** Interactive HTML PdfAnnotation layer (preserves annotations[] / reorderAnnotations order) */
    HTML_ANNOTATIONS: 20,
    /** Solid selection indicator line for selected line/arrow/distance (on top of placed lines, below handles) */
    ANNOTATION_SELECTION_LINE: 29,
    /** Selection resize handles scoped inside HTML_ANNOTATIONS */
    ANNOTATION_HANDLE: 30,
    /** Callout pointer handle scoped inside HTML_ANNOTATIONS */
    ANNOTATION_POINTER_HANDLE: 31,
    /** Live ghost previews (typewriterPreview, stampPreview) */
    GHOST_PREVIEW: 22,
    /** Live draw drafts, snap guides & labels (Left, Tab, Center, Right), debug highlight */
    SNAP_AND_DRAFT: 24,
  },
  /** Insertion-mode viewport highlight border inside <main> */
  INSERTION_BORDER: 30,
  /** Search & Highlight bar docked inside <main> */
  SEARCH_BAR: 35,
} as const;

export const TOOLBAR_TIER_Z = {
  HEADER: 100,
  RIBBON: 100,
  /** Local button z-index inside a compact toolbar cell (e.g., cap-link toggle over bracket SVG) */
  LOCAL_CONTROL: 1,
} as const;

export const OVERLAY_TIER_Z = {
  /** Starting z-index for the bottommost active overlay in Tier 3 */
  BASE: 1000,
  /** Local control z-index scoped inside a modal stacking context */
  LOCAL_CONTROL: 1,
  /** Local sticky headers scoped inside scrollable modal sub-lists */
  LOCAL_STICKY: 10,
  /** Local sub-overlay inside a modal (e.g., fullscreen image crop preview inside SignatureStampsModal) */
  LOCAL_SUB_OVERLAY: 20,
  /** Non-interactive toast notification layer above overlays */
  TOAST: 5000,
} as const;

interface OverlayStackContextValue {
  order: string[];
  register: (id: string) => void;
  unregister: (id: string) => void;
  bringToFront: (id: string) => void;
}

const noop = () => {};

const OverlayStackContext = createContext<OverlayStackContextValue>({
  order: [],
  register: noop,
  unregister: noop,
  bringToFront: noop,
});

export const OverlayStackProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [order, setOrder] = useState<string[]>([]);

  const register = useCallback((id: string) => {
    setOrder((prev) => {
      if (prev[prev.length - 1] === id) return prev;
      return [...prev.filter((item) => item !== id), id];
    });
  }, []);

  const unregister = useCallback((id: string) => {
    setOrder((prev) => {
      if (!prev.includes(id)) return prev;
      return prev.filter((item) => item !== id);
    });
  }, []);

  const bringToFront = useCallback((id: string) => {
    setOrder((prev) => {
      if (prev.length === 0) return [id];
      if (prev[prev.length - 1] === id) return prev;
      if (!prev.includes(id)) return [...prev, id];
      return [...prev.filter((item) => item !== id), id];
    });
  }, []);

  const value = useMemo(
    () => ({ order, register, unregister, bringToFront }),
    [order, register, unregister, bringToFront]
  );

  return <OverlayStackContext.Provider value={value}>{children}</OverlayStackContext.Provider>;
};

/**
 * Registers an overlay in the centralized OverlayStackProvider while open,
 * assigns its dynamic z-index in Tier 3, cleans up on close/unmount,
 * and provides a stable `bringToFront` callback for pointer focus.
 */
export function useOverlayLayer(id?: string, isOpen = true): {
  overlayId: string;
  zIndex: number;
  bringToFront: () => void;
  isTopmost: boolean;
} {
  const autoId = useId();
  const overlayId = id || `overlay-${autoId}`;
  const { order, register, unregister, bringToFront } = useContext(OverlayStackContext);

  useLayoutEffect(() => {
    if (!isOpen) {
      unregister(overlayId);
      return;
    }
    register(overlayId);
    return () => {
      unregister(overlayId);
    };
  }, [overlayId, isOpen, register, unregister]);

  const idx = order.indexOf(overlayId);
  // Before useLayoutEffect registers a newly opened overlay, reserve the next top slot
  // so frame-0 renders immediately above all currently open overlays without flicker.
  const zIndex = idx >= 0 ? OVERLAY_TIER_Z.BASE + idx : OVERLAY_TIER_Z.BASE + order.length;
  const isTopmost = idx < 0 || idx === order.length - 1;

  const handleBringToFront = useCallback(() => {
    bringToFront(overlayId);
  }, [bringToFront, overlayId]);

  return { overlayId, zIndex, bringToFront: handleBringToFront, isTopmost };
}

export interface OverlayPortalProps {
  id?: string;
  open?: boolean;
  children: (args: {
    overlayId: string;
    zIndex: number;
    bringToFront: () => void;
    isTopmost: boolean;
  }) => React.ReactNode;
}

/**
 * Portals an Overlay Tier UI element (menu, dropdown, popover, floating widget, modal)
 * into document.body so it escapes Toolbar/Workspace stacking contexts while participating
 * in dynamic open-order & click-to-front stacking.
 */
export const OverlayPortal: React.FC<OverlayPortalProps> = ({ id, open = true, children }) => {
  const { overlayId, zIndex, bringToFront, isTopmost } = useOverlayLayer(id, open);

  if (!open || typeof document === 'undefined') {
    return null;
  }

  return createPortal(children({ overlayId, zIndex, bringToFront, isTopmost }), document.body);
};
