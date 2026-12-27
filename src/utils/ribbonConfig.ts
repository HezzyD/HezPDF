export type MainRibbonItemSize = 'large' | 'medium' | 'icon';

export type MainRibbonMode = 'default' | 'blueprint';

export type MainRibbonItemCategory =
  | 'Text & Sign'
  | 'Highlight'
  | 'Shapes & Markup'
  | 'Page'
  | 'Forms'
  | 'Tools';

export type MainRibbonItemId =
  // Current Home items
  | 'typewriter'
  | 'signature'
  | 'stamp'
  | 'quick-tag'
  | 'highlight'
  | 'area-highlight'
  | 'search-highlight'
  | 'rect'
  | 'arrow'
  | 'line'
  | 'oval'
  | 'cloud'
  | 'callout'
  | 'textbox'
  | 'fix-scan'
  | 'distance'
  | 'insert-pages'
  | 'delete-pages'
  | 'extract-pages'
  | 'snapshot'
  | 'clipboard'
  | 'email-compress'
  | 'create-forms'
  | 'flat-edit'
  | 'fix-form'
  // Additional "Available to Add" items
  | 'checkmark'
  | 'ink'
  | 'pages-panel'
  | 'page-queue'
  | 'saved-text'
  | 'rotate-left'
  | 'rotate-right';

export interface MainRibbonItemEntry {
  type: 'item';
  id: MainRibbonItemId;
  size: MainRibbonItemSize;
  subItemId?: MainRibbonItemId | null;
}

export interface MainRibbonDividerEntry {
  type: 'divider';
}

export type MainRibbonEntry = MainRibbonItemEntry | MainRibbonDividerEntry;

export interface MainRibbonLayoutPrefs {
  schemaVersion: 1;
  defaultMode: MainRibbonEntry[] | null;
  blueprintMode: MainRibbonEntry[] | null;
  knownDefaultItemIds: string[];
}

export interface MainRibbonItemMeta {
  id: MainRibbonItemId;
  label: string;
  category: MainRibbonItemCategory;
  defaultSize: MainRibbonItemSize;
  defaultSubItemId?: MainRibbonItemId | null;
  supportedSizes: readonly MainRibbonItemSize[];
  visibility?: 'always' | 'when-has-form-fields';
  description: string;
}

export const MAIN_RIBBON_CATEGORIES: readonly MainRibbonItemCategory[] = [
  'Text & Sign',
  'Highlight',
  'Shapes & Markup',
  'Page',
  'Forms',
  'Tools',
] as const;

export const MAIN_RIBBON_ITEM_REGISTRY: Record<MainRibbonItemId, MainRibbonItemMeta> = {
  typewriter: {
    id: 'typewriter',
    label: 'Typewriter',
    category: 'Text & Sign',
    defaultSize: 'large',
    defaultSubItemId: 'saved-text',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description:
      'Place text anywhere on the page. Defaults to pairing with Saved Text when Large.',
  },
  signature: {
    id: 'signature',
    label: 'Signatures',
    category: 'Text & Sign',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Choose, place, or manage saved signatures.',
  },
  stamp: {
    id: 'stamp',
    label: 'Stamps',
    category: 'Text & Sign',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Choose, place, lock, or manage custom text, symbol, and image stamps.',
  },
  'quick-tag': {
    id: 'quick-tag',
    label: 'Quick Tag',
    category: 'Text & Sign',
    defaultSize: 'medium',
    supportedSizes: ['medium'],
    visibility: 'always',
    description: 'Inline header tag input and formatting settings (Medium size only).',
  },
  highlight: {
    id: 'highlight',
    label: 'Text Highlight',
    category: 'Highlight',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Highlight selected text or drag across text lines.',
  },
  'area-highlight': {
    id: 'area-highlight',
    label: 'Area Highlight',
    category: 'Highlight',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Draw a translucent highlight box over any region or text.',
  },
  'search-highlight': {
    id: 'search-highlight',
    label: 'Search & Highlight',
    category: 'Highlight',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Search document text and highlight matches (Ctrl+F).',
  },
  rect: {
    id: 'rect',
    label: 'Rectangle',
    category: 'Shapes & Markup',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Draw a rectangle markup.',
  },
  arrow: {
    id: 'arrow',
    label: 'Arrow',
    category: 'Shapes & Markup',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Draw an arrow markup with configurable line caps.',
  },
  line: {
    id: 'line',
    label: 'Line',
    category: 'Shapes & Markup',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Draw a straight line markup.',
  },
  oval: {
    id: 'oval',
    label: 'Oval',
    category: 'Shapes & Markup',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Draw an oval or circle markup.',
  },
  cloud: {
    id: 'cloud',
    label: 'Cloud',
    category: 'Shapes & Markup',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Draw a revision cloud markup.',
  },
  callout: {
    id: 'callout',
    label: 'Callout',
    category: 'Shapes & Markup',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Place a callout box with a leader arrow.',
  },
  textbox: {
    id: 'textbox',
    label: 'Textbox',
    category: 'Shapes & Markup',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Draw a bordered text box annotation.',
  },
  'fix-scan': {
    id: 'fix-scan',
    label: 'Fix Scan',
    category: 'Tools',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Auto-orient, deskew, clean up, and run OCR on scanned pages.',
  },
  distance: {
    id: 'distance',
    label: 'Measure',
    category: 'Shapes & Markup',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Measure scaled distances on drawings and blueprints.',
  },
  'insert-pages': {
    id: 'insert-pages',
    label: 'Insert',
    category: 'Page',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Insert blank pages or merge another PDF into this document.',
  },
  'delete-pages': {
    id: 'delete-pages',
    label: 'Delete',
    category: 'Page',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Delete pages from the active document.',
  },
  'extract-pages': {
    id: 'extract-pages',
    label: 'Extract',
    category: 'Page',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Extract selected pages as a new PDF file.',
  },
  snapshot: {
    id: 'snapshot',
    label: 'Snapshot',
    category: 'Tools',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Drag a region to capture a crisp 1:1 PNG snapshot to the clipboard.',
  },
  clipboard: {
    id: 'clipboard',
    label: 'Clipboard',
    category: 'Tools',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Open workspace clipboard history to copy or paste items.',
  },
  'email-compress': {
    id: 'email-compress',
    label: 'Email PDF',
    category: 'Page',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Compress, save, attach, and drag or copy the PDF into email.',
  },
  'create-forms': {
    id: 'create-forms',
    label: 'Create Forms',
    category: 'Forms',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Enter Form Mode to create, move, and configure interactive PDF form fields.',
  },
  'flat-edit': {
    id: 'flat-edit',
    label: 'Edit Flat PDF',
    category: 'Tools',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Select, move, resize, delete, and edit native flat PDF text, images, and shapes.',
  },
  'fix-form': {
    id: 'fix-form',
    label: 'Fix Form',
    category: 'Forms',
    defaultSize: 'large',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'when-has-form-fields',
    description:
      'Contextual tool (shown when the PDF has form fields) to align and resize single-line form fields.',
  },
  // Additional "Available to Add" items
  checkmark: {
    id: 'checkmark',
    label: 'Checkmark',
    category: 'Shapes & Markup',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Place a crisp checkmark stamp anywhere on the page.',
  },
  ink: {
    id: 'ink',
    label: 'Pen Draw',
    category: 'Shapes & Markup',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Freehand pen drawing tool.',
  },
  'pages-panel': {
    id: 'pages-panel',
    label: 'Pages',
    category: 'Page',
    defaultSize: 'large',
    defaultSubItemId: 'page-queue',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description:
      'Open the floating Pages panel. Defaults to pairing with Queue when Large.',
  },
  'page-queue': {
    id: 'page-queue',
    label: 'Queue',
    category: 'Page',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Toggle Page Queue mode to collect pages for printing, extracting, or rotating.',
  },
  'saved-text': {
    id: 'saved-text',
    label: 'Saved Text',
    category: 'Text & Sign',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Open the reusable Saved Text presets widget.',
  },
  'rotate-left': {
    id: 'rotate-left',
    label: 'Rotate Left',
    category: 'Page',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Rotate the current page 90° counter-clockwise.',
  },
  'rotate-right': {
    id: 'rotate-right',
    label: 'Rotate Right',
    category: 'Page',
    defaultSize: 'medium',
    supportedSizes: ['large', 'medium', 'icon'],
    visibility: 'always',
    description: 'Rotate the current page 90° clockwise.',
  },
};

export const MAIN_RIBBON_ITEM_IDS = Object.keys(
  MAIN_RIBBON_ITEM_REGISTRY
) as MainRibbonItemId[];

export const MAIN_RIBBON_ITEM_LIST: readonly MainRibbonItemMeta[] = MAIN_RIBBON_ITEM_IDS.map(
  (id) => MAIN_RIBBON_ITEM_REGISTRY[id]
);

export function isMainRibbonItemId(value: unknown): value is MainRibbonItemId {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(MAIN_RIBBON_ITEM_REGISTRY, value)
  );
}

/**
 * Every ribbon item except `quick-tag` (inline text input) can be selected as a Large sub-button.
 */
export function canBeMainRibbonSubItem(id: MainRibbonItemId): boolean {
  return id !== 'quick-tag';
}

/**
 * Collect all item IDs currently occupied on the ribbon, including both primary entries
 * and any `subItemId` attached to a `'large'` entry.
 */
export function getUsedMainRibbonItemIds(
  entries: readonly MainRibbonEntry[]
): Set<MainRibbonItemId> {
  const used = new Set<MainRibbonItemId>();
  for (const entry of entries) {
    if (entry.type !== 'item') continue;
    used.add(entry.id);
    if (entry.size === 'large' && entry.subItemId && isMainRibbonItemId(entry.subItemId)) {
      used.add(entry.subItemId);
    }
  }
  return used;
}

/**
 * Factory default Home ribbon layout for Default view mode.
 * Matches the exact factory-default order, sizes, sub-buttons, and dividers.
 */
export const DEFAULT_MAIN_RIBBON_LAYOUT: readonly MainRibbonEntry[] = [
  { type: 'item', id: 'typewriter', size: 'large', subItemId: 'saved-text' },
  { type: 'item', id: 'signature', size: 'medium' },
  { type: 'item', id: 'stamp', size: 'medium' },
  { type: 'item', id: 'quick-tag', size: 'medium' },
  { type: 'item', id: 'highlight', size: 'medium' },
  { type: 'item', id: 'area-highlight', size: 'medium' },
  { type: 'item', id: 'search-highlight', size: 'medium' },
  { type: 'item', id: 'rect', size: 'medium' },
  { type: 'item', id: 'arrow', size: 'medium' },
  { type: 'item', id: 'line', size: 'medium' },
  { type: 'item', id: 'oval', size: 'medium' },
  { type: 'item', id: 'cloud', size: 'medium' },
  { type: 'item', id: 'callout', size: 'medium' },
  { type: 'item', id: 'textbox', size: 'medium' },
  { type: 'item', id: 'distance', size: 'medium' },
  { type: 'divider' },
  { type: 'item', id: 'insert-pages', size: 'medium' },
  { type: 'item', id: 'delete-pages', size: 'medium' },
  { type: 'item', id: 'extract-pages', size: 'medium' },
  { type: 'item', id: 'snapshot', size: 'medium' },
  { type: 'item', id: 'clipboard', size: 'medium' },
  { type: 'item', id: 'email-compress', size: 'medium' },
  { type: 'divider' },
  { type: 'item', id: 'fix-scan', size: 'medium' },
  { type: 'item', id: 'create-forms', size: 'medium' },
  { type: 'item', id: 'flat-edit', size: 'medium' },
  { type: 'divider' },
  { type: 'item', id: 'fix-form', size: 'large' },
];

/**
 * Factory default Home ribbon layout for Blueprint view mode.
 * Features Typewriter large (+ Saved Text sub-button) + Measure large upfront,
 * Sign & Stamp moved to its own group, and omits any duplicate medium Measure button.
 */
export const BLUEPRINT_MAIN_RIBBON_LAYOUT: readonly MainRibbonEntry[] = [
  { type: 'item', id: 'typewriter', size: 'large', subItemId: 'saved-text' },
  { type: 'item', id: 'distance', size: 'large' },
  { type: 'item', id: 'highlight', size: 'medium' },
  { type: 'item', id: 'area-highlight', size: 'medium' },
  { type: 'item', id: 'search-highlight', size: 'medium' },
  { type: 'item', id: 'rect', size: 'medium' },
  { type: 'item', id: 'arrow', size: 'medium' },
  { type: 'item', id: 'line', size: 'medium' },
  { type: 'item', id: 'oval', size: 'medium' },
  { type: 'item', id: 'cloud', size: 'medium' },
  { type: 'item', id: 'callout', size: 'medium' },
  { type: 'item', id: 'textbox', size: 'medium' },
  { type: 'divider' },
  { type: 'item', id: 'insert-pages', size: 'medium' },
  { type: 'item', id: 'delete-pages', size: 'medium' },
  { type: 'item', id: 'extract-pages', size: 'medium' },
  { type: 'item', id: 'snapshot', size: 'medium' },
  { type: 'item', id: 'clipboard', size: 'medium' },
  { type: 'item', id: 'email-compress', size: 'medium' },
  { type: 'divider' },
  { type: 'item', id: 'signature', size: 'medium' },
  { type: 'item', id: 'stamp', size: 'medium' },
  { type: 'item', id: 'quick-tag', size: 'medium' },
  { type: 'divider' },
  { type: 'item', id: 'fix-scan', size: 'medium' },
  { type: 'item', id: 'create-forms', size: 'medium' },
  { type: 'item', id: 'flat-edit', size: 'medium' },
  { type: 'divider' },
  { type: 'item', id: 'fix-form', size: 'large' },
];

export function cloneMainRibbonEntries(entries: readonly MainRibbonEntry[]): MainRibbonEntry[] {
  return entries.map((e) => (e.type === 'divider' ? { type: 'divider' } : { ...e }));
}

export function getFactoryMainRibbonLayout(mode: MainRibbonMode): MainRibbonEntry[] {
  return cloneMainRibbonEntries(
    mode === 'blueprint' ? BLUEPRINT_MAIN_RIBBON_LAYOUT : DEFAULT_MAIN_RIBBON_LAYOUT
  );
}

export function getAllDefaultMainRibbonItemIds(): MainRibbonItemId[] {
  const seen = new Set<MainRibbonItemId>();
  const result: MainRibbonItemId[] = [];
  for (const layout of [DEFAULT_MAIN_RIBBON_LAYOUT, BLUEPRINT_MAIN_RIBBON_LAYOUT]) {
    for (const entry of layout) {
      if (entry.type === 'item') {
        if (!seen.has(entry.id)) {
          seen.add(entry.id);
          result.push(entry.id);
        }
        if (entry.subItemId && !seen.has(entry.subItemId)) {
          seen.add(entry.subItemId);
          result.push(entry.subItemId);
        }
      }
    }
  }
  return result;
}

export function createDefaultMainRibbonLayoutPrefs(): MainRibbonLayoutPrefs {
  return {
    schemaVersion: 1,
    defaultMode: null,
    blueprintMode: null,
    knownDefaultItemIds: getAllDefaultMainRibbonItemIds(),
  };
}

/**
 * Collapse consecutive dividers and strip leading/trailing dividers.
 */
export function collapseMainRibbonDividers(entries: readonly MainRibbonEntry[]): MainRibbonEntry[] {
  const cleaned: MainRibbonEntry[] = [];
  for (const entry of entries) {
    if (entry.type === 'divider') {
      if (cleaned.length === 0) continue;
      if (cleaned[cleaned.length - 1].type === 'divider') continue;
      cleaned.push({ type: 'divider' });
    } else {
      cleaned.push(entry);
    }
  }
  while (cleaned.length > 0 && cleaned[cleaned.length - 1].type === 'divider') {
    cleaned.pop();
  }
  return cleaned;
}

/**
 * Sanitize an arbitrary persisted entry array:
 * - Drops unknown item IDs or malformed entries
 * - Clamps invalid size to item.defaultSize
 * - Validates `subItemId` (must be a valid non-`quick-tag` item ID, not equal to `entry.id`,
 *   and only preserved when `entry.size === 'large'`)
 * - Deduplicates repeated item IDs across BOTH primary entries and `subItemId`s so a tool
 *   assigned as a `subItemId` is never duplicated as a standalone entry
 * - Collapses consecutive / leading / trailing dividers
 */
export function sanitizeMainRibbonEntries(raw: unknown): MainRibbonEntry[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<MainRibbonItemId>();
  const intermediate: MainRibbonEntry[] = [];

  for (const candidate of raw) {
    if (!candidate || typeof candidate !== 'object') continue;
    const obj = candidate as Record<string, unknown>;
    if (obj.type === 'divider') {
      intermediate.push({ type: 'divider' });
      continue;
    }
    if (obj.type === 'item' && isMainRibbonItemId(obj.id)) {
      if (seenIds.has(obj.id)) continue;
      seenIds.add(obj.id);
      const meta = MAIN_RIBBON_ITEM_REGISTRY[obj.id];
      const rawSize = obj.size;
      const validSize: MainRibbonItemSize =
        typeof rawSize === 'string' &&
        (meta.supportedSizes as readonly string[]).includes(rawSize)
          ? (rawSize as MainRibbonItemSize)
          : meta.defaultSize;

      let validSubItemId: MainRibbonItemId | undefined;
      if (
        validSize === 'large' &&
        isMainRibbonItemId(obj.subItemId) &&
        canBeMainRibbonSubItem(obj.subItemId) &&
        obj.subItemId !== obj.id &&
        !seenIds.has(obj.subItemId)
      ) {
        validSubItemId = obj.subItemId;
        seenIds.add(obj.subItemId);
      }

      intermediate.push(
        validSubItemId
          ? { type: 'item', id: obj.id, size: validSize, subItemId: validSubItemId }
          : { type: 'item', id: obj.id, size: validSize }
      );
    }
  }

  return collapseMainRibbonDividers(intermediate);
}

/**
 * Resolve the effective ordered entries for a mode, honoring factory defaults
 * and legacy `showTagInput === false` when the mode has not been customized yet.
 */
export function resolveMainRibbonEntries(
  prefs: MainRibbonLayoutPrefs,
  mode: MainRibbonMode,
  options?: { showTagInput?: boolean }
): MainRibbonEntry[] {
  const custom = mode === 'blueprint' ? prefs.blueprintMode : prefs.defaultMode;
  if (custom !== null) {
    return custom;
  }
  const factory = getFactoryMainRibbonLayout(mode);
  if (options?.showTagInput === false) {
    return collapseMainRibbonDividers(
      factory.filter((entry) => !(entry.type === 'item' && entry.id === 'quick-tag'))
    );
  }
  return factory;
}

export type PackedRibbonColumn =
  | { kind: 'large'; entry: MainRibbonItemEntry }
  | { kind: 'medium-stack'; entries: MainRibbonItemEntry[] }
  | { kind: 'icon-stack'; entries: MainRibbonItemEntry[] }
  | { kind: 'divider' };

export interface PackMainRibbonOptions {
  /** Whether contextual `fix-form` item should be visible (when PDF has form fields) */
  showFixForm?: boolean;
  /** Optional additional visibility predicate */
  isItemVisible?: (id: MainRibbonItemId) => boolean;
}

/**
 * Auto-packing column builder for the Main Ribbon (Home tab).
 *
 * - Invisible contextual items are stripped before packing so hidden items never leave
 *   empty gaps or double dividers.
 * - `'large'` items and `'divider'`s flush any active stack and render as their own slot.
 * - Consecutive `'medium'` items pack up to 3 rows per column (stretching to the longest item).
 * - Consecutive `'icon'` items pack up to 3 rows into their own tight square column,
 *   flushing separately from `'medium'` items so icon squares never stretch horizontally.
 */
export function packMainRibbonEntries(
  entries: readonly MainRibbonEntry[],
  options: PackMainRibbonOptions = {}
): PackedRibbonColumn[] {
  const { showFixForm = false, isItemVisible } = options;

  // Step 1: Strip invisible contextual items & hidden contextual sub-buttons, then collapse edge/double dividers
  const visibleRaw: MainRibbonEntry[] = [];
  for (const entry of entries) {
    if (entry.type === 'divider') {
      visibleRaw.push(entry);
      continue;
    }
    const meta = MAIN_RIBBON_ITEM_REGISTRY[entry.id];
    if (!meta) continue;
    if (meta.visibility === 'when-has-form-fields' && !showFixForm) continue;
    if (isItemVisible && !isItemVisible(entry.id)) continue;

    if (entry.size === 'large' && entry.subItemId) {
      const subMeta = MAIN_RIBBON_ITEM_REGISTRY[entry.subItemId];
      const subVisible =
        Boolean(subMeta) &&
        canBeMainRibbonSubItem(entry.subItemId) &&
        !(subMeta.visibility === 'when-has-form-fields' && !showFixForm) &&
        !(isItemVisible && !isItemVisible(entry.subItemId));
      visibleRaw.push(
        subVisible
          ? entry
          : { type: 'item', id: entry.id, size: 'large' }
      );
      continue;
    }

    visibleRaw.push(entry);
  }
  const cleaned = collapseMainRibbonDividers(visibleRaw);

  // Step 2: Pack left-to-right into render columns
  const columns: PackedRibbonColumn[] = [];
  let mediumStack: MainRibbonItemEntry[] = [];
  let iconStack: MainRibbonItemEntry[] = [];

  const flushMedium = () => {
    if (mediumStack.length > 0) {
      columns.push({ kind: 'medium-stack', entries: mediumStack });
      mediumStack = [];
    }
  };

  const flushIcon = () => {
    if (iconStack.length > 0) {
      columns.push({ kind: 'icon-stack', entries: iconStack });
      iconStack = [];
    }
  };

  const flushAll = () => {
    flushMedium();
    flushIcon();
  };

  for (const entry of cleaned) {
    if (entry.type === 'divider') {
      flushAll();
      columns.push({ kind: 'divider' });
      continue;
    }

    if (entry.size === 'large') {
      flushAll();
      columns.push({ kind: 'large', entry });
      continue;
    }

    if (entry.size === 'medium') {
      flushIcon();
      mediumStack.push(entry);
      if (mediumStack.length === 3) {
        flushMedium();
      }
      continue;
    }

    // entry.size === 'icon'
    flushMedium();
    iconStack.push(entry);
    if (iconStack.length === 3) {
      flushIcon();
    }
  }

  flushAll();
  return columns;
}
