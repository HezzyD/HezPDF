const flatEditChainsByDocKey = new Map<string, Promise<unknown>>();

/**
 * Serializes all Rust flat-edit mutations for a given document tab (`docKey`)
 * so rapid sequential operations (auto-commit on blur/switch, drag/resize,
 * batch ribbon edits, modal font replacement, paragraph commit) never race
 * against each other on the backend PDFium document or revision counters.
 */
export function runFlatEditSerialized<T>(
  docKey: string,
  fn: () => Promise<T>
): Promise<T> {
  const key = docKey || '__default__';
  const prev = flatEditChainsByDocKey.get(key) ?? Promise.resolve();
  const next = prev.then(
    () => fn(),
    () => fn()
  );
  const tail = next.then(
    () => undefined,
    () => undefined
  );
  flatEditChainsByDocKey.set(key, tail);
  void tail.finally(() => {
    if (flatEditChainsByDocKey.get(key) === tail) {
      flatEditChainsByDocKey.delete(key);
    }
  });
  return next;
}

type DirtyInlineFlusher = () => Promise<void> | void;

const activeInlineEditFlushers = new Map<string, { docKey: string; flush: DirtyInlineFlusher }>();

/**
 * Registers an active single-line inline editor's imperative flush routine so
 * App.tsx can synchronously kick off a serialized commit BEFORE tool switches,
 * tab switches, Read-Only toggles, or Form Mode switches unmount the overlay.
 */
export function registerFlatInlineEditFlusher(
  flusherId: string,
  docKey: string,
  flush: DirtyInlineFlusher
): () => void {
  activeInlineEditFlushers.set(flusherId, { docKey, flush });
  return () => {
    const cur = activeInlineEditFlushers.get(flusherId);
    if (cur && cur.flush === flush) {
      activeInlineEditFlushers.delete(flusherId);
    }
  };
}

/**
 * Triggers any active dirty single-line inline editor flushers (for a specific
 * `targetDocKey`, or all active documents when omitted). Returns a promise that
 * resolves once all triggered flushers settle.
 */
export function flushDirtyFlatInlineEdits(targetDocKey?: string | null): Promise<void> {
  const tasks: Promise<void>[] = [];
  for (const entry of Array.from(activeInlineEditFlushers.values())) {
    if (targetDocKey && entry.docKey !== targetDocKey) continue;
    try {
      const res = entry.flush();
      if (res && typeof (res as Promise<void>).then === 'function') {
        tasks.push(
          (res as Promise<void>).catch(() => {
            // Errors are surfaced via overlay modal callbacks
          })
        );
      }
    } catch {
      // Ignore synchronous flusher errors
    }
  }
  return tasks.length > 0 ? Promise.all(tasks).then(() => undefined) : Promise.resolve();
}

/**
 * Tracks the latest widened paragraph box width (in PDF points) when Auto Grow
 * Sides expanded an active joined-paragraph inline editor, so both overlay
 * commits and external App.tsx flushes commit the exact widened `maxWidthPt`.
 */
const activeParagraphEffectiveWidthPt = new Map<string, number>();

export function setActiveFlatParagraphEffectiveWidthPt(
  docKey: string,
  pageNumber: number,
  widthPt: number | null
): void {
  const key = `${docKey}::${pageNumber}`;
  if (widthPt === null || !Number.isFinite(widthPt) || widthPt <= 0) {
    activeParagraphEffectiveWidthPt.delete(key);
  } else {
    activeParagraphEffectiveWidthPt.set(key, widthPt);
  }
}

export function getActiveFlatParagraphEffectiveWidthPt(
  docKey: string,
  pageNumber: number
): number | null {
  return activeParagraphEffectiveWidthPt.get(`${docKey}::${pageNumber}`) ?? null;
}

type InlineAlignUpdater = (align: 'left' | 'center' | 'right') => boolean;

const activeInlineAlignUpdaters = new Map<
  string,
  { docKey: string; update: InlineAlignUpdater }
>();

/**
 * Registers an active single-line inline editor's alignment updater so clicking
 * Left / Center / Right on the Ribbon updates `inlineEdit.align` live in place
 * without firing a no-op Rust rewrite or closing the inline editor.
 */
export function registerFlatInlineAlignUpdater(
  updaterId: string,
  docKey: string,
  update: InlineAlignUpdater
): () => void {
  activeInlineAlignUpdaters.set(updaterId, { docKey, update });
  return () => {
    const cur = activeInlineAlignUpdaters.get(updaterId);
    if (cur && cur.update === update) {
      activeInlineAlignUpdaters.delete(updaterId);
    }
  };
}

/**
 * Updates alignment on any active single-line inline editor for `targetDocKey`.
 * Returns `true` if an active single-line inline editor handled the alignment update.
 */
export function updateActiveFlatInlineAlign(
  targetDocKey: string,
  align: 'left' | 'center' | 'right'
): boolean {
  let handled = false;
  for (const entry of Array.from(activeInlineAlignUpdaters.values())) {
    if (entry.docKey !== targetDocKey) continue;
    try {
      if (entry.update(align)) {
        handled = true;
      }
    } catch {
      // Ignore updater errors
    }
  }
  return handled;
}

