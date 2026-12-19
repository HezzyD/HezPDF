import { OVERLAY_TIER_Z } from './uiStacking';

export interface UiSpotlightOptions {
  /** Optional short pill label displayed beside the spotlight ring. */
  label?: string;
  /** Total visible spotlight duration in milliseconds (default: 2100). */
  durationMs?: number;
  /** Maximum time to wait for a newly-mounted tab/modal target in ms (default: 520). */
  maxWaitMs?: number;
}

let activeCleanup: (() => void) | null = null;

function escapeAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

function findVisibleTarget(targetId: string): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const selector = `[data-search-target="${escapeAttrValue(targetId)}"]`;
  const nodes = document.querySelectorAll<HTMLElement>(selector);
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    if (!el.isConnected) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    return el;
  }
  return null;
}

/** Cancel and remove any currently running UI spotlight overlay. */
export function cancelActiveUiSpotlight(): void {
  if (activeCleanup) {
    const fn = activeCleanup;
    activeCleanup = null;
    fn();
  }
}

/**
 * Finds `[data-search-target="<targetId>"]` (retrying across animation frames while
 * tabs or modals finish mounting), scrolls it into view, and renders a non-interactive
 * pulsing highlight ring + optional pill label that auto-cleans after ~2 seconds.
 */
export function spotlightUiTarget(
  targetId: string,
  options?: UiSpotlightOptions
): () => void {
  cancelActiveUiSpotlight();
  if (typeof window === 'undefined' || typeof document === 'undefined' || !targetId) {
    return () => {};
  }

  const durationMs = Math.max(900, options?.durationMs ?? 2100);
  const maxWaitMs = Math.max(120, options?.maxWaitMs ?? 520);
  const label = options?.label?.trim() || '';

  let cancelled = false;
  let waitRafId: number | null = null;
  let trackRafId: number | null = null;
  let fadeTimer: number | null = null;
  let removeTimer: number | null = null;
  let overlayRoot: HTMLDivElement | null = null;

  const cleanup = () => {
    if (cancelled) return;
    cancelled = true;
    if (waitRafId !== null) {
      window.cancelAnimationFrame(waitRafId);
      waitRafId = null;
    }
    if (trackRafId !== null) {
      window.cancelAnimationFrame(trackRafId);
      trackRafId = null;
    }
    if (fadeTimer !== null) {
      window.clearTimeout(fadeTimer);
      fadeTimer = null;
    }
    if (removeTimer !== null) {
      window.clearTimeout(removeTimer);
      removeTimer = null;
    }
    if (overlayRoot && overlayRoot.parentNode) {
      overlayRoot.parentNode.removeChild(overlayRoot);
    }
    overlayRoot = null;
    if (activeCleanup === cleanup) {
      activeCleanup = null;
    }
  };

  activeCleanup = cleanup;

  const mountOverlay = (el: HTMLElement) => {
    if (cancelled) return;

    try {
      el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    } catch {
      try {
        el.scrollIntoView();
      } catch {
        // Ignore scroll errors on detached elements
      }
    }

    const root = document.createElement('div');
    root.setAttribute('data-hez-ui-spotlight', targetId);
    root.style.position = 'fixed';
    root.style.inset = '0';
    root.style.pointerEvents = 'none';
    root.style.zIndex = String(OVERLAY_TIER_Z.TOAST + 60);
    root.style.overflow = 'hidden';

    const ring = document.createElement('div');
    ring.style.position = 'fixed';
    ring.style.pointerEvents = 'none';
    ring.style.boxSizing = 'border-box';
    ring.style.border = '2px solid #2563eb';
    ring.style.background = 'rgba(59, 130, 246, 0.10)';
    ring.style.boxShadow =
      '0 0 0 3px rgba(37, 99, 235, 0.24), 0 4px 18px rgba(37, 99, 235, 0.28)';

    const halo = document.createElement('div');
    halo.style.position = 'fixed';
    halo.style.pointerEvents = 'none';
    halo.style.boxSizing = 'border-box';
    halo.style.border = '2px solid rgba(37, 99, 235, 0.75)';
    halo.style.background = 'transparent';

    root.appendChild(halo);
    root.appendChild(ring);

    let pill: HTMLDivElement | null = null;
    if (label) {
      pill = document.createElement('div');
      pill.textContent = label;
      pill.style.position = 'fixed';
      pill.style.pointerEvents = 'none';
      pill.style.padding = '3px 8px';
      pill.style.borderRadius = '9999px';
      pill.style.background = '#1d4ed8';
      pill.style.color = '#ffffff';
      pill.style.fontSize = '11px';
      pill.style.fontWeight = '600';
      pill.style.lineHeight = '1.2';
      pill.style.letterSpacing = '0.01em';
      pill.style.whiteSpace = 'nowrap';
      pill.style.maxWidth = '280px';
      pill.style.overflow = 'hidden';
      pill.style.textOverflow = 'ellipsis';
      pill.style.boxShadow = '0 4px 12px rgba(15, 23, 42, 0.26)';
      root.appendChild(pill);
    }

    document.body.appendChild(root);
    overlayRoot = root;

    const PAD = 3;
    const syncPosition = () => {
      if (cancelled) return;
      if (!el.isConnected) {
        cleanup();
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        ring.style.opacity = '0';
        halo.style.opacity = '0';
        if (pill) pill.style.opacity = '0';
        return;
      }
      ring.style.opacity = '1';
      if (pill) pill.style.opacity = '1';

      const computedRadius = parseFloat(window.getComputedStyle(el).borderRadius || '0');
      const radiusPx = Number.isFinite(computedRadius)
        ? Math.min(14, Math.max(6, Math.round(computedRadius + 2)))
        : 8;

      const left = Math.round(rect.left - PAD);
      const top = Math.round(rect.top - PAD);
      const width = Math.round(rect.width + PAD * 2);
      const height = Math.round(rect.height + PAD * 2);

      ring.style.left = `${left}px`;
      ring.style.top = `${top}px`;
      ring.style.width = `${width}px`;
      ring.style.height = `${height}px`;
      ring.style.borderRadius = `${radiusPx}px`;

      halo.style.left = `${left}px`;
      halo.style.top = `${top}px`;
      halo.style.width = `${width}px`;
      halo.style.height = `${height}px`;
      halo.style.borderRadius = `${radiusPx}px`;

      if (pill) {
        const pillRect = pill.getBoundingClientRect();
        const pillW = pillRect.width || 120;
        const pillH = pillRect.height || 22;
        const idealLeft = rect.left + rect.width / 2 - pillW / 2;
        const clampedLeft = Math.max(
          8,
          Math.min(window.innerWidth - pillW - 8, idealLeft)
        );
        const placeAbove = top >= pillH + 12;
        const pillTop = placeAbove
          ? top - pillH - 6
          : Math.min(window.innerHeight - pillH - 8, top + height + 6);
        pill.style.left = `${Math.round(clampedLeft)}px`;
        pill.style.top = `${Math.round(pillTop)}px`;
      }
    };

    syncPosition();

    // Smooth pulse via Web Animations API (no external CSS file required)
    if (typeof halo.animate === 'function') {
      halo.animate(
        [
          { transform: 'scale(1)', opacity: 0.85 },
          { transform: 'scale(1.07, 1.2)', opacity: 0 },
        ],
        {
          duration: 720,
          iterations: Math.max(2, Math.ceil((durationMs - 250) / 720)),
          easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
        }
      );
    }
    if (typeof ring.animate === 'function') {
      ring.animate(
        [
          {
            boxShadow:
              '0 0 0 3px rgba(37, 99, 235, 0.28), 0 4px 18px rgba(37, 99, 235, 0.32)',
          },
          {
            boxShadow:
              '0 0 0 5px rgba(37, 99, 235, 0.14), 0 4px 22px rgba(37, 99, 235, 0.22)',
          },
          {
            boxShadow:
              '0 0 0 3px rgba(37, 99, 235, 0.28), 0 4px 18px rgba(37, 99, 235, 0.32)',
          },
        ],
        {
          duration: 900,
          iterations: Math.max(2, Math.ceil(durationMs / 900)),
          easing: 'ease-in-out',
        }
      );
    }

    const trackLoop = () => {
      if (cancelled) return;
      syncPosition();
      trackRafId = window.requestAnimationFrame(trackLoop);
    };
    trackRafId = window.requestAnimationFrame(trackLoop);

    const fadeOutMs = 280;
    fadeTimer = window.setTimeout(() => {
      if (cancelled || !overlayRoot) return;
      if (typeof overlayRoot.animate === 'function') {
        overlayRoot.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: fadeOutMs,
          easing: 'ease-out',
          fill: 'forwards',
        });
      } else {
        overlayRoot.style.opacity = '0';
      }
    }, Math.max(200, durationMs - fadeOutMs));

    removeTimer = window.setTimeout(cleanup, durationMs);
  };

  const startedAt = performance.now();
  const pollForTarget = () => {
    if (cancelled) return;
    const found = findVisibleTarget(targetId);
    if (found) {
      mountOverlay(found);
      return;
    }
    if (performance.now() - startedAt >= maxWaitMs) {
      cleanup();
      return;
    }
    waitRafId = window.requestAnimationFrame(pollForTarget);
  };

  pollForTarget();
  return cleanup;
}
