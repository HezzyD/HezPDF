import type { AnnotationType, PdfAnnotation, ToolId } from '../types/pdf';
import { isFormFieldType } from './styleCapabilities';

export type SelectAllStage = 'primary' | 'type-all-pages' | 'mode-page' | 'mode-all-pages';

export interface SelectAllScopeParams {
  viewMode: string;
  activeTool: ToolId | string;
  annotations: PdfAnnotation[];
  currentPage: number;
}

export interface SelectAllScopeResult {
  mode: 'form' | 'annotate';
  currentPage: number;
  filteredType: AnnotationType | null;
  primaryIds: string[];
  allOfTypeAllPagesIds: string[];
  allInModeOnPageIds: string[];
  allInModeAllPagesIds: string[];
  singularLabel: string;
  pluralLabel: string;
  modeSingularLabel: string;
  modePluralLabel: string;
}

const FORM_TOOL_TO_TYPE: Partial<Record<ToolId, AnnotationType>> = {
  'form-textfield': 'form-textfield',
  'form-checkbox': 'form-checkbox',
  'form-radio': 'form-radio',
  'form-dropdown': 'form-dropdown',
  'form-listbox': 'form-listbox',
  'form-button': 'form-button',
  'form-signature': 'form-signature',
};

const ANNOT_TOOL_TO_TYPE: Partial<Record<ToolId, AnnotationType>> = {
  rect: 'rect',
  oval: 'oval',
  cloud: 'cloud',
  line: 'line',
  arrow: 'arrow',
  distance: 'distance',
  textbox: 'textbox',
  callout: 'callout',
  typewriter: 'typewriter',
  highlight: 'highlight',
  'area-highlight': 'area-highlight',
  stamp: 'image-stamp',
  signature: 'signature',
  checkmark: 'checkmark',
};

const TYPE_LABELS: Record<AnnotationType, [string, string]> = {
  rect: ['rectangle', 'rectangles'],
  oval: ['oval', 'ovals'],
  cloud: ['cloud', 'clouds'],
  line: ['line', 'lines'],
  arrow: ['arrow', 'arrows'],
  distance: ['measurement', 'measurements'],
  textbox: ['text box', 'text boxes'],
  callout: ['callout', 'callouts'],
  typewriter: ['typewriter note', 'typewriter notes'],
  highlight: ['highlight', 'highlights'],
  'area-highlight': ['area highlight', 'area highlights'],
  'image-stamp': ['stamp', 'stamps'],
  signature: ['signature', 'signatures'],
  checkmark: ['checkmark', 'checkmarks'],
  'form-textfield': ['text field', 'text fields'],
  'form-checkbox': ['checkbox', 'checkboxes'],
  'form-radio': ['radio button', 'radio buttons'],
  'form-dropdown': ['dropdown', 'dropdowns'],
  'form-listbox': ['list box', 'list boxes'],
  'form-button': ['button', 'buttons'],
  'form-signature': ['signature field', 'signature fields'],
  ink: ['ink stroke', 'ink strokes'],
};

/**
 * Pure resolver determining which annotations/form fields Ctrl+A should select
 * and what broader scope expansions are available for the floating scope pill.
 *
 * Returns `null` when Ctrl+A must NOT be intercepted for annotation/field selection
 * (e.g., native PDF text selection in default mode).
 */
export function resolveSelectAllScope({
  viewMode,
  activeTool,
  annotations,
  currentPage,
}: SelectAllScopeParams): SelectAllScopeResult | null {
  const isFormMode = viewMode === 'form';

  // Preserve PDF text selection when in default/normal mode with the text-select tool
  if (!isFormMode && (activeTool === 'text-select' || activeTool === 'select')) {
    return null;
  }

  if (isFormMode) {
    // In Create Form mode, Ctrl+A strictly targets form fields only (zero non-form markups,
    // even when Non-Form Annotations is set to Normal/editable).
    const allFormFields = annotations.filter((a) => isFormFieldType(a.type));
    const allInModeAllPagesIds = allFormFields.map((a) => a.id);
    const allInModeOnPageIds = allFormFields
      .filter((a) => a.pageNumber === currentPage)
      .map((a) => a.id);

    const mappedFormType = FORM_TOOL_TO_TYPE[activeTool as ToolId] ?? null;
    if (mappedFormType) {
      const ofTypeAll = allFormFields.filter((a) => a.type === mappedFormType);
      const ofTypePage = ofTypeAll.filter((a) => a.pageNumber === currentPage);
      const [singular, plural] = TYPE_LABELS[mappedFormType] || ['form field', 'form fields'];
      return {
        mode: 'form',
        currentPage,
        filteredType: mappedFormType,
        primaryIds: ofTypePage.map((a) => a.id),
        allOfTypeAllPagesIds: ofTypeAll.map((a) => a.id),
        allInModeOnPageIds,
        allInModeAllPagesIds,
        singularLabel: singular,
        pluralLabel: plural,
        modeSingularLabel: 'form field',
        modePluralLabel: 'form fields',
      };
    }

    return {
      mode: 'form',
      currentPage,
      filteredType: null,
      primaryIds: allInModeOnPageIds,
      allOfTypeAllPagesIds: allInModeAllPagesIds,
      allInModeOnPageIds,
      allInModeAllPagesIds,
      singularLabel: 'form field',
      pluralLabel: 'form fields',
      modeSingularLabel: 'form field',
      modePluralLabel: 'form fields',
    };
  }

  // Normal / Annotate mode: strictly non-form annotations
  const allNonFormAnnots = annotations.filter((a) => !isFormFieldType(a.type));
  const allInModeAllPagesIds = allNonFormAnnots.map((a) => a.id);
  const allInModeOnPageIds = allNonFormAnnots
    .filter((a) => a.pageNumber === currentPage)
    .map((a) => a.id);

  const mappedAnnotType = ANNOT_TOOL_TO_TYPE[activeTool as ToolId] ?? null;
  if (mappedAnnotType) {
    const ofTypeAll = allNonFormAnnots.filter((a) => a.type === mappedAnnotType);
    const ofTypePage = ofTypeAll.filter((a) => a.pageNumber === currentPage);
    const [singular, plural] = TYPE_LABELS[mappedAnnotType] || ['annotation', 'annotations'];
    return {
      mode: 'annotate',
      currentPage,
      filteredType: mappedAnnotType,
      primaryIds: ofTypePage.map((a) => a.id),
      allOfTypeAllPagesIds: ofTypeAll.map((a) => a.id),
      allInModeOnPageIds,
      allInModeAllPagesIds,
      singularLabel: singular,
      pluralLabel: plural,
      modeSingularLabel: 'annotation',
      modePluralLabel: 'annotations',
    };
  }

  return {
    mode: 'annotate',
    currentPage,
    filteredType: null,
    primaryIds: allInModeOnPageIds,
    allOfTypeAllPagesIds: allInModeAllPagesIds,
    allInModeOnPageIds,
    allInModeAllPagesIds,
    singularLabel: 'annotation',
    pluralLabel: 'annotations',
    modeSingularLabel: 'annotation',
    modePluralLabel: 'annotations',
  };
}

/**
 * Returns true if the current DOM focus or event target is inside an editable control,
 * modal dialog, or open menu where Ctrl+A should not be hijacked by canvas selection.
 */
export function isSelectAllBlockedByFocusOrMenu(
  targetEl: HTMLElement | null,
  activeEl: HTMLElement | null
): boolean {
  const isBlockedEl = (el: HTMLElement | null): boolean => {
    if (!el) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (
      el.closest(
        '[contenteditable="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
      )
    ) {
      return true;
    }
    return false;
  };
  return isBlockedEl(targetEl) || isBlockedEl(activeEl);
}
