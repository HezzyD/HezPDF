import { AnnotationType, FormFieldConfig } from '../types/pdf';

export type FormFieldFlagCategory = 'general' | 'visibility' | 'text' | 'radio' | 'choice';

export type FormFieldFlagKey =
  | 'readOnly'
  | 'required'
  | 'noExport'
  | 'hidden'
  | 'noPrint'
  | 'noView'
  | 'annotLocked'
  | 'multiline'
  | 'password'
  | 'comb'
  | 'doNotScroll'
  | 'doNotSpellCheck'
  | 'richText'
  | 'fileSelect'
  | 'noToggleToOff'
  | 'radiosInUnison'
  | 'allowCustomText'
  | 'sortOptions'
  | 'multiSelect'
  | 'commitOnSelChange';

export interface FormFieldFlagDefinition {
  key: FormFieldFlagKey;
  label: string;
  category: FormFieldFlagCategory;
  applicableTypes: AnnotationType[];
  bitMask: number;
  description: string;
  /** True when the flag applies specifically to editable dropdowns in the choice category */
  requiresEditableDropdown?: boolean;
}

export const ALL_FORM_FIELD_TYPES: AnnotationType[] = [
  'form-textfield',
  'form-checkbox',
  'form-radio',
  'form-dropdown',
  'form-listbox',
  'form-button',
];

export const FORM_FIELD_FLAG_CATEGORY_LABELS: Record<FormFieldFlagCategory, string> = {
  general: 'General',
  visibility: 'Visibility & Print',
  text: 'Text Input',
  radio: 'Radio Group',
  choice: 'Choices',
};

export const FORM_FIELD_FLAG_CATEGORY_ORDER: FormFieldFlagCategory[] = [
  'general',
  'visibility',
  'text',
  'radio',
  'choice',
];

export const FORM_FIELD_FLAG_CATALOG: FormFieldFlagDefinition[] = [
  // General (all form field types)
  {
    key: 'readOnly',
    label: 'Read-Only',
    category: 'general',
    applicableTypes: ALL_FORM_FIELD_TYPES,
    bitMask: 1 << 0,
    description: 'Prevent users from editing or changing this field in Fill Mode.',
  },
  {
    key: 'required',
    label: 'Required',
    category: 'general',
    applicableTypes: ALL_FORM_FIELD_TYPES,
    bitMask: 1 << 1,
    description: 'Require a value before submitting or exporting the form.',
  },
  {
    key: 'noExport',
    label: 'No Export',
    category: 'general',
    applicableTypes: ALL_FORM_FIELD_TYPES,
    bitMask: 1 << 2,
    description:
      'Exclude from data exports to Excel/CSV or form submissions (still visible when saving, printing, or flattening the PDF).',
  },

  // Visibility & Print (PDF Widget /F annotation flags)
  {
    key: 'hidden',
    label: 'Hidden',
    category: 'visibility',
    applicableTypes: ALL_FORM_FIELD_TYPES,
    bitMask: 1 << 1,
    description: 'Hide this field on screen and in printed or flattened output.',
  },
  {
    key: 'noPrint',
    label: 'Screen Only (No Print)',
    category: 'visibility',
    applicableTypes: ALL_FORM_FIELD_TYPES,
    bitMask: 1 << 2,
    description: 'Show this field on screen in Fill Mode, but omit it when printing or flattening.',
  },
  {
    key: 'noView',
    label: 'Print Only (No View)',
    category: 'visibility',
    applicableTypes: ALL_FORM_FIELD_TYPES,
    bitMask: 1 << 5,
    description: 'Hide this field on screen in Fill Mode, while keeping it visible when printed or flattened.',
  },
  {
    key: 'annotLocked',
    label: 'Locked',
    category: 'visibility',
    applicableTypes: ALL_FORM_FIELD_TYPES,
    bitMask: 1 << 7,
    description: 'Mark widget annotation position and appearance as locked in compliant PDF viewers.',
  },

  // Text Input (form-textfield)
  {
    key: 'multiline',
    label: 'Multiline',
    category: 'text',
    applicableTypes: ['form-textfield'],
    bitMask: 1 << 12,
    description: 'Wrap text across multiple lines inside the field.',
  },
  {
    key: 'password',
    label: 'Password',
    category: 'text',
    applicableTypes: ['form-textfield'],
    bitMask: 1 << 13,
    description: 'Mask entered characters so sensitive input stays hidden.',
  },
  {
    key: 'comb',
    label: 'Comb',
    category: 'text',
    applicableTypes: ['form-textfield'],
    bitMask: 1 << 24,
    description: 'Split text into equally spaced character cells (requires Max Len).',
  },
  {
    key: 'doNotScroll',
    label: 'Do Not Scroll',
    category: 'text',
    applicableTypes: ['form-textfield'],
    bitMask: 1 << 23,
    description: 'Stop accepting input once text fills the visible field box.',
  },
  {
    key: 'doNotSpellCheck',
    label: 'Do Not Spell Check',
    category: 'text',
    applicableTypes: ['form-textfield'],
    bitMask: 1 << 22,
    description: 'Disable spell-checking on entered text.',
  },
  {
    key: 'richText',
    label: 'Rich Text',
    category: 'text',
    applicableTypes: ['form-textfield'],
    bitMask: 1 << 25,
    description: 'Mark field as supporting rich text formatting in PDF viewers.',
  },
  {
    key: 'fileSelect',
    label: 'File Select',
    category: 'text',
    applicableTypes: ['form-textfield'],
    bitMask: 1 << 20,
    description: 'Treat entered text as a file path selected by the user.',
  },

  // Radio Group (form-radio)
  {
    key: 'noToggleToOff',
    label: 'No Toggle to Off',
    category: 'radio',
    applicableTypes: ['form-radio'],
    bitMask: 1 << 14,
    description: 'Once selected, clicking the active radio button cannot uncheck it.',
  },
  {
    key: 'radiosInUnison',
    label: 'Radios in Unison',
    category: 'radio',
    applicableTypes: ['form-radio'],
    bitMask: 1 << 25,
    description: 'Keep radio buttons with the same export value checked together.',
  },

  // Choices (form-dropdown / form-listbox)
  {
    key: 'allowCustomText',
    label: 'Allow Custom Text',
    category: 'choice',
    applicableTypes: ['form-dropdown'],
    bitMask: 1 << 18,
    description: 'Let users type custom text in addition to picking from the list.',
  },
  {
    key: 'sortOptions',
    label: 'Sort Options',
    category: 'choice',
    applicableTypes: ['form-dropdown', 'form-listbox'],
    bitMask: 1 << 19,
    description: 'Display options sorted alphabetically without changing stored order.',
  },
  {
    key: 'multiSelect',
    label: 'Multi-Select',
    category: 'choice',
    applicableTypes: ['form-listbox'],
    bitMask: 1 << 21,
    description: 'Allow selecting multiple items at once (Ctrl/Cmd+Click).',
  },
  {
    key: 'doNotSpellCheck',
    label: 'Do Not Spell Check',
    category: 'choice',
    applicableTypes: ['form-dropdown'],
    bitMask: 1 << 22,
    description: 'Disable spell-checking for custom text typed into this dropdown.',
    requiresEditableDropdown: true,
  },
  {
    key: 'commitOnSelChange',
    label: 'Commit on Selection Change',
    category: 'choice',
    applicableTypes: ['form-dropdown', 'form-listbox'],
    bitMask: 1 << 26,
    description: 'Commit the chosen option immediately when selected.',
  },
];

/**
 * Reads the boolean state of a catalog flag from a FormFieldConfig.
 */
export function getFormFieldFlagChecked(
  key: FormFieldFlagKey,
  config?: FormFieldConfig
): boolean {
  if (!config) return false;
  switch (key) {
    case 'readOnly':
      return Boolean(config.readOnly);
    case 'required':
      return Boolean(config.required);
    case 'noExport':
      return Boolean(config.noExport);
    case 'hidden':
      return Boolean(config.hidden);
    case 'noPrint':
      return Boolean(config.noPrint);
    case 'noView':
      return Boolean(config.noView);
    case 'annotLocked':
      return Boolean(config.annotLocked);
    case 'multiline':
      return Boolean(config.multiline);
    case 'password':
      return Boolean(config.password);
    case 'comb':
      return Boolean(
        config.comb &&
          !config.multiline &&
          !config.password &&
          (config.maxLength ?? 0) > 0
      );
    case 'doNotScroll':
      return config.scrollLongText === false;
    case 'doNotSpellCheck':
      return Boolean(config.doNotSpellCheck);
    case 'richText':
      return Boolean(config.richText);
    case 'fileSelect':
      return Boolean(config.fileSelect);
    case 'noToggleToOff':
      return Boolean(config.noToggleToOff);
    case 'radiosInUnison':
      return Boolean(config.radiosInUnison);
    case 'allowCustomText':
      return Boolean(config.allowCustomText);
    case 'sortOptions':
      return Boolean(config.sortOptions);
    case 'multiSelect':
      return Boolean(config.multiSelect);
    case 'commitOnSelChange':
      return Boolean(config.commitOnSelChange);
  }
}

/**
 * Returns a Partial<FormFieldConfig> patch for toggling a flag cleanly (including mutual exclusions).
 */
export function buildFormFieldFlagPatch(
  key: FormFieldFlagKey,
  checked: boolean
): Partial<FormFieldConfig> {
  switch (key) {
    case 'doNotScroll':
      return { scrollLongText: !checked };
    case 'multiline':
      return {
        multiline: checked,
        ...(checked ? { password: false, comb: false } : {}),
      };
    case 'password':
      return {
        password: checked,
        ...(checked ? { multiline: false, comb: false } : {}),
      };
    case 'comb':
      return {
        comb: checked,
        ...(checked ? { multiline: false, password: false } : {}),
      };
    case 'readOnly':
      return { readOnly: checked };
    case 'required':
      return { required: checked };
    case 'noExport':
      return { noExport: checked };
    case 'hidden':
      return { hidden: checked };
    case 'noPrint':
      return { noPrint: checked };
    case 'noView':
      return { noView: checked };
    case 'annotLocked':
      return { annotLocked: checked };
    case 'doNotSpellCheck':
      return { doNotSpellCheck: checked };
    case 'richText':
      return { richText: checked };
    case 'fileSelect':
      return { fileSelect: checked };
    case 'noToggleToOff':
      return { noToggleToOff: checked };
    case 'radiosInUnison':
      return { radiosInUnison: checked };
    case 'allowCustomText':
      return { allowCustomText: checked };
    case 'sortOptions':
      return { sortOptions: checked };
    case 'multiSelect':
      return { multiSelect: checked };
    case 'commitOnSelChange':
      return { commitOnSelChange: checked };
  }
}

/**
 * Returns categorized flag definitions shared across ALL provided field types.
 * For mixed multi-selection, automatically intersects to only shared applicable flags (e.g. General).
 */
export function getCategorizedFlagsForTypes(
  fieldTypes: AnnotationType[],
  options?: { isEditableDropdown?: boolean }
): Array<{
  category: FormFieldFlagCategory;
  label: string;
  flags: FormFieldFlagDefinition[];
}> {
  const uniqueTypes = Array.from(new Set(fieldTypes));
  if (uniqueTypes.length === 0) return [];

  const applicable = FORM_FIELD_FLAG_CATALOG.filter((def) => {
    const allMatch = uniqueTypes.every((t) => def.applicableTypes.includes(t));
    if (!allMatch) return false;
    if (
      def.requiresEditableDropdown &&
      options?.isEditableDropdown === false
    ) {
      return false;
    }
    return true;
  });

  const groups: Array<{
    category: FormFieldFlagCategory;
    label: string;
    flags: FormFieldFlagDefinition[];
  }> = [];

  for (const cat of FORM_FIELD_FLAG_CATEGORY_ORDER) {
    const flags = applicable.filter((f) => f.category === cat);
    if (flags.length > 0) {
      groups.push({
        category: cat,
        label: FORM_FIELD_FLAG_CATEGORY_LABELS[cat],
        flags,
      });
    }
  }
  return groups;
}

/**
 * Counts how many applicable flags are currently active on a form field config.
 */
export function countActiveFormFieldFlags(
  fieldType: AnnotationType,
  config?: FormFieldConfig
): number {
  const groups = getCategorizedFlagsForTypes([fieldType], {
    isEditableDropdown:
      fieldType === 'form-dropdown' ? Boolean(config?.allowCustomText) : undefined,
  });
  let count = 0;
  for (const g of groups) {
    for (const f of g.flags) {
      if (getFormFieldFlagChecked(f.key, config)) {
        count++;
      }
    }
  }
  return count;
}

/**
 * Bit-preserving `/Ff` merge helper.
 * Starts from `config?.originalFlags ?? baseFlags ?? 0`, sets/clears ONLY the bit masks
 * valid for `fieldType` (keeping bit 26 `richText` vs. `radiosInUnison` strictly scoped),
 * enforces structural button/choice type bits, and preserves any unknown/reserved PDF bits untouched.
 */
export function mergeFieldFlags(
  baseFlags: number,
  fieldType: AnnotationType,
  config?: FormFieldConfig
): number {
  let flags =
    typeof config?.originalFlags === 'number' && Number.isFinite(config.originalFlags)
      ? config.originalFlags
      : baseFlags || 0;

  // Enforce structural field-subtype identity bits while keeping unknown/reserved bits intact
  if (fieldType === 'form-checkbox') {
    flags &= ~(1 << 15); // Not Radio
    flags &= ~(1 << 16); // Not Pushbutton
  } else if (fieldType === 'form-radio') {
    flags |= 1 << 15; // Radio
    flags &= ~(1 << 16); // Not Pushbutton
  } else if (fieldType === 'form-button') {
    flags |= 1 << 16; // Pushbutton (bit 17)
    flags &= ~(1 << 15); // Not Radio
  } else if (fieldType === 'form-dropdown') {
    flags |= 1 << 17; // Combo
  } else if (fieldType === 'form-listbox') {
    flags &= ~(1 << 17); // Not Combo (List Box)
  }

  for (const def of FORM_FIELD_FLAG_CATALOG) {
    // Visibility & Print flags live on annotation /F (handled by mergeAnnotFlags), never on /Ff
    if (def.category === 'visibility') continue;
    if (!def.applicableTypes.includes(fieldType)) continue;
    const isSet = getFormFieldFlagChecked(def.key, config);
    if (isSet) {
      flags |= def.bitMask;
    } else {
      flags &= ~def.bitMask;
    }
  }

  // Ensure unsigned 32-bit safe integer for PDF /Ff
  return flags >>> 0;
}

/**
 * Bit-preserving `/F` annotation-flag merge helper for PDF Widget annotations.
 * Starts from `config?.originalAnnotFlags ?? baseFlags ?? 4` (default Print bit set),
 * updates Hidden (bit 2), Print (bit 3, inverse of noPrint), NoView (bit 6), and
 * Locked (bit 8), while preserving all other unknown PDF `/F` bits intact.
 */
export function mergeAnnotFlags(
  baseFlags: number | undefined,
  config?: FormFieldConfig
): number {
  let flags =
    typeof config?.originalAnnotFlags === 'number' && Number.isFinite(config.originalAnnotFlags)
      ? config.originalAnnotFlags
      : typeof baseFlags === 'number' && Number.isFinite(baseFlags)
        ? baseFlags
        : 4;

  // Bit 2 (1 << 1 = 2): Hidden
  if (config?.hidden) {
    flags |= 1 << 1;
  } else {
    flags &= ~(1 << 1);
  }

  // Bit 3 (1 << 2 = 4): Print (clear when noPrint is true)
  if (config?.noPrint) {
    flags &= ~(1 << 2);
  } else {
    flags |= 1 << 2;
  }

  // Bit 6 (1 << 5 = 32): NoView (print only)
  if (config?.noView) {
    flags |= 1 << 5;
  } else {
    flags &= ~(1 << 5);
  }

  // Bit 8 (1 << 7 = 128): Locked
  if (config?.annotLocked) {
    flags |= 1 << 7;
  } else {
    flags &= ~(1 << 7);
  }

  return flags >>> 0;
}
