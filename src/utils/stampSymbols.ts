import type { PredefinedStamp } from '../types/pdf';

export type StampSymbolCategory = 'standard' | 'wingdings' | 'wingdings2' | 'webdings';

export interface StampSymbolPath {
  d: string;
  fill?: boolean;
  stroke?: boolean;
  strokeWidth?: number;
  fillRule?: 'nonzero' | 'evenodd';
}

export interface StampSymbolDef {
  id: string;
  name: string;
  category: StampSymbolCategory;
  equivLabel?: string; // e.g., "Wingdings" / "Wingdings 2" / "Webdings"
  charCode?: string; // Legacy font character key (e.g., "P" for Wingdings 2 Check Mark)
  keywords: string[];
  paths: StampSymbolPath[];
}

export const PLAIN_CHECK_SYMBOL: StampSymbolDef = {
  id: 'plain-check',
  name: 'Simple Checkmark',
  category: 'standard',
  keywords: ['check', 'checkmark', 'plain', 'simple', 'tick', 'approve', 'yes', 'done', 'ok'],
  paths: [{ d: 'M3.6 13.2L10.08 19.68L21.12 4.8', stroke: true, strokeWidth: 2.6 }],
};

export const BUILTIN_SIMPLE_CHECKMARK_STAMP: PredefinedStamp = {
  id: '__builtin-simple-checkmark__',
  label: 'Simple Checkmark (Built-in)',
  kind: 'symbol-stamp',
  symbolId: 'plain-check',
  color: '#0F172A',
  textColor: '#0F172A',
  borderColor: 'transparent',
  fillColor: 'transparent',
  borderOpacity: 0,
  fillOpacity: 0,
  textOpacity: 1,
  borderWidth: 0,
  defaultWidthPt: 24,
  defaultHeightPt: 24,
  visible: true,
};

export const STAMP_SYMBOLS: StampSymbolDef[] = [
  // =========================================================================
  // STANDARD SYMBOLS
  // =========================================================================
  {
    id: 'sym-check',
    name: 'Checkmark',
    category: 'standard',
    keywords: ['check', 'tick', 'approve', 'yes', 'done', 'ok', 'wingdings'],
    paths: [{ d: 'M4.5 12.5L9.5 17.5L19.5 6.5', stroke: true, strokeWidth: 2.6 }],
  },
  {
    id: 'sym-check-double',
    name: 'Double Check',
    category: 'standard',
    keywords: ['check', 'double', 'verified', 'approve', 'complete'],
    paths: [
      { d: 'M2.5 13L6.5 17L14.5 7', stroke: true, strokeWidth: 2.2 },
      { d: 'M9 14.5L11.5 17L21 7', stroke: true, strokeWidth: 2.2 },
    ],
  },
  {
    id: 'sym-cross',
    name: 'Cross / X',
    category: 'standard',
    keywords: ['cross', 'x', 'close', 'no', 'reject', 'cancel', 'delete'],
    paths: [
      { d: 'M5.5 5.5L18.5 18.5', stroke: true, strokeWidth: 2.6 },
      { d: 'M18.5 5.5L5.5 18.5', stroke: true, strokeWidth: 2.6 },
    ],
  },
  {
    id: 'sym-circle-check',
    name: 'Circle Check',
    category: 'standard',
    keywords: ['check', 'circle', 'verified', 'pass', 'approve'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M7.8 12.3L10.7 15.2L16.4 9', stroke: true, strokeWidth: 2.2 },
    ],
  },
  {
    id: 'sym-circle-cross',
    name: 'Circle Cross',
    category: 'standard',
    keywords: ['cross', 'circle', 'reject', 'fail', 'error', 'cancel'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M8.5 8.5L15.5 15.5', stroke: true, strokeWidth: 2.2 },
      { d: 'M15.5 8.5L8.5 15.5', stroke: true, strokeWidth: 2.2 },
    ],
  },
  {
    id: 'sym-star-solid',
    name: 'Star (Solid)',
    category: 'standard',
    keywords: ['star', 'favorite', 'rating', 'highlight', 'wingdings'],
    paths: [
      {
        d: 'M12 2.5L14.9 8.4L21.4 9.3L16.7 13.9L17.8 20.4L12 17.3L6.2 20.4L7.3 13.9L2.6 9.3L9.1 8.4Z',
        fill: true,
      },
    ],
  },
  {
    id: 'sym-star-outline',
    name: 'Star (Outline)',
    category: 'standard',
    keywords: ['star', 'outline', 'rating', 'wingdings'],
    paths: [
      {
        d: 'M12 2.5L14.9 8.4L21.4 9.3L16.7 13.9L17.8 20.4L12 17.3L6.2 20.4L7.3 13.9L2.6 9.3L9.1 8.4Z',
        stroke: true,
        strokeWidth: 2,
      },
    ],
  },
  {
    id: 'sym-heart-solid',
    name: 'Heart (Solid)',
    category: 'standard',
    keywords: ['heart', 'love', 'like', 'favorite', 'wingdings'],
    paths: [
      {
        d: 'M12 20.5C12 20.5 3.5 14.8 3.5 8.8C3.5 5.9 5.8 3.8 8.4 3.8C10.1 3.8 11.4 4.7 12 6C12.6 4.7 13.9 3.8 15.6 3.8C18.2 3.8 20.5 5.9 20.5 8.8C20.5 14.8 12 20.5 12 20.5Z',
        fill: true,
      },
    ],
  },
  {
    id: 'sym-warning',
    name: 'Warning Triangle',
    category: 'standard',
    keywords: ['warning', 'alert', 'caution', 'hazard', 'danger', 'exclamation'],
    paths: [
      { d: 'M12 3L21.5 19.5H2.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M12 9.2V14', stroke: true, strokeWidth: 2.2 },
      { d: 'M12 17.2A0.9 0.9 0 1 1 11.99 17.2Z', fill: true },
    ],
  },
  {
    id: 'sym-info',
    name: 'Information',
    category: 'standard',
    keywords: ['info', 'information', 'help', 'note', 'webdings'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M12 11V16.5', stroke: true, strokeWidth: 2.2 },
      { d: 'M12 7.5A1 1 0 1 1 11.99 7.5Z', fill: true },
    ],
  },
  {
    id: 'sym-question',
    name: 'Question Mark',
    category: 'standard',
    keywords: ['question', 'help', 'unknown', 'ask'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M9.3 9.2C9.6 7.8 10.7 7 12.1 7C13.7 7 14.8 8 14.8 9.4C14.8 10.7 13.7 11.3 12.6 12C12.1 12.3 12 12.7 12 13.5', stroke: true, strokeWidth: 2 },
      { d: 'M12 16.9A0.95 0.95 0 1 1 11.99 16.9Z', fill: true },
    ],
  },
  {
    id: 'sym-ban',
    name: 'Prohibited / Ban',
    category: 'standard',
    keywords: ['ban', 'no', 'prohibited', 'stop', 'forbidden', 'not'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 2.2 },
      { d: 'M5.5 5.5L18.5 18.5', stroke: true, strokeWidth: 2.2 },
    ],
  },
  {
    id: 'sym-plus',
    name: 'Plus',
    category: 'standard',
    keywords: ['plus', 'add', 'positive', 'cross'],
    paths: [
      { d: 'M12 4.5V19.5', stroke: true, strokeWidth: 2.5 },
      { d: 'M4.5 12H19.5', stroke: true, strokeWidth: 2.5 },
    ],
  },
  {
    id: 'sym-minus',
    name: 'Minus',
    category: 'standard',
    keywords: ['minus', 'dash', 'subtract', 'negative'],
    paths: [{ d: 'M4.5 12H19.5', stroke: true, strokeWidth: 2.5 }],
  },
  {
    id: 'sym-arrow-right',
    name: 'Arrow Right',
    category: 'standard',
    keywords: ['arrow', 'right', 'next', 'forward', 'direction', 'wingdings'],
    paths: [
      { d: 'M4 12H19', stroke: true, strokeWidth: 2.4 },
      { d: 'M13.5 6.5L19.5 12L13.5 17.5', stroke: true, strokeWidth: 2.4 },
    ],
  },
  {
    id: 'sym-arrow-left',
    name: 'Arrow Left',
    category: 'standard',
    keywords: ['arrow', 'left', 'back', 'previous', 'direction', 'wingdings'],
    paths: [
      { d: 'M20 12H5', stroke: true, strokeWidth: 2.4 },
      { d: 'M10.5 6.5L4.5 12L10.5 17.5', stroke: true, strokeWidth: 2.4 },
    ],
  },
  {
    id: 'sym-arrow-up',
    name: 'Arrow Up',
    category: 'standard',
    keywords: ['arrow', 'up', 'top', 'north', 'direction', 'wingdings'],
    paths: [
      { d: 'M12 20V5', stroke: true, strokeWidth: 2.4 },
      { d: 'M6.5 10.5L12 4.5L17.5 10.5', stroke: true, strokeWidth: 2.4 },
    ],
  },
  {
    id: 'sym-arrow-down',
    name: 'Arrow Down',
    category: 'standard',
    keywords: ['arrow', 'down', 'bottom', 'south', 'direction', 'wingdings'],
    paths: [
      { d: 'M12 4V19', stroke: true, strokeWidth: 2.4 },
      { d: 'M6.5 13.5L12 19.5L17.5 13.5', stroke: true, strokeWidth: 2.4 },
    ],
  },
  {
    id: 'sym-checkbox-empty',
    name: 'Checkbox (Empty)',
    category: 'standard',
    keywords: ['box', 'checkbox', 'square', 'unchecked', 'wingdings'],
    paths: [{ d: 'M4 4H20V20H4Z', stroke: true, strokeWidth: 2 }],
  },
  {
    id: 'sym-checkbox-checked',
    name: 'Checkbox (Checked)',
    category: 'standard',
    keywords: ['box', 'checkbox', 'checked', 'tick', 'wingdings'],
    paths: [
      { d: 'M4 4H20V20H4Z', stroke: true, strokeWidth: 2 },
      { d: 'M7.5 12.2L10.6 15.3L16.8 8.8', stroke: true, strokeWidth: 2.2 },
    ],
  },
  {
    id: 'sym-checkbox-x',
    name: 'Checkbox (X)',
    category: 'standard',
    keywords: ['box', 'checkbox', 'cross', 'x', 'wingdings'],
    paths: [
      { d: 'M4 4H20V20H4Z', stroke: true, strokeWidth: 2 },
      { d: 'M8 8L16 16', stroke: true, strokeWidth: 2.1 },
      { d: 'M16 8L8 16', stroke: true, strokeWidth: 2.1 },
    ],
  },
  {
    id: 'sym-diamond-solid',
    name: 'Diamond',
    category: 'standard',
    keywords: ['diamond', 'lozenge', 'bullet', 'shape', 'wingdings'],
    paths: [{ d: 'M12 2.5L21.5 12L12 21.5L2.5 12Z', fill: true }],
  },
  {
    id: 'sym-diamond-outline',
    name: 'Hollow Diamond',
    category: 'standard',
    keywords: ['diamond', 'hollow', 'outline', 'lozenge', 'shape', 'wingdings'],
    paths: [{ d: 'M12 3L21 12L12 21L3 12Z', stroke: true, strokeWidth: 2 }],
  },
  {
    id: 'sym-circle-solid',
    name: 'Solid Circle',
    category: 'standard',
    keywords: ['circle', 'dot', 'solid', 'bullet', 'shape', 'wingdings'],
    paths: [{ d: 'M12 3.2A8.8 8.8 0 1 1 3.2 12A8.8 8.8 0 0 1 12 3.2Z', fill: true }],
  },
  {
    id: 'sym-square-solid',
    name: 'Solid Square',
    category: 'standard',
    keywords: ['square', 'box', 'solid', 'block', 'shape', 'wingdings'],
    paths: [{ d: 'M4 4H20V20H4Z', fill: true }],
  },
  {
    id: 'sym-triangle-solid',
    name: 'Solid Triangle',
    category: 'standard',
    keywords: ['triangle', 'delta', 'solid', 'up', 'shape', 'wingdings'],
    paths: [{ d: 'M12 3.5L21 19.5H3Z', fill: true }],
  },
  {
    id: 'sym-circle-dot',
    name: 'Bullseye / Target',
    category: 'standard',
    keywords: ['circle', 'target', 'bullseye', 'radio', 'wingdings'],
    paths: [
      { d: 'M12 3A9 9 0 1 1 3 12A9 9 0 0 1 12 3Z', stroke: true, strokeWidth: 2 },
      { d: 'M12 8.2A3.8 3.8 0 1 1 8.2 12A3.8 3.8 0 0 1 12 8.2Z', fill: true },
    ],
  },
  {
    id: 'sym-copyright',
    name: 'Copyright (©)',
    category: 'standard',
    keywords: ['copyright', 'legal', 'c', 'symbol'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 1.9 },
      { d: 'M14.8 9.2C14.1 8.4 13.1 8 12 8C9.8 8 8.2 9.7 8.2 12C8.2 14.3 9.8 16 12 16C13.1 16 14.1 15.6 14.8 14.8', stroke: true, strokeWidth: 2 },
    ],
  },

  // =========================================================================
  // WINGDINGS EQUIVALENTS
  // =========================================================================
  {
    id: 'wd-pencil',
    name: 'Pencil',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['pencil', 'write', 'edit', 'sign', 'wingdings'],
    paths: [
      { d: 'M15.5 4.5L19.5 8.5L8 20H4V16L15.5 4.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M13.5 6.5L17.5 10.5', stroke: true, strokeWidth: 1.8 },
    ],
  },
  {
    id: 'wd-scissors',
    name: 'Scissors',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['scissors', 'cut', 'trim', 'wingdings'],
    paths: [
      { d: 'M6 4.5A2.5 2.5 0 1 1 3.5 7A2.5 2.5 0 0 1 6 4.5Z', stroke: true, strokeWidth: 1.9 },
      { d: 'M6 14.5A2.5 2.5 0 1 1 3.5 17A2.5 2.5 0 0 1 6 14.5Z', stroke: true, strokeWidth: 1.9 },
      { d: 'M8.2 8.2L20 17.5', stroke: true, strokeWidth: 2 },
      { d: 'M8.2 15.8L20 6.5', stroke: true, strokeWidth: 2 },
    ],
  },
  {
    id: 'wd-phone',
    name: 'Telephone',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['phone', 'telephone', 'call', 'contact', 'wingdings'],
    paths: [
      {
        d: 'M5.5 3.5H9L10.8 7.8L8.4 9.6C9.6 12 11.5 13.9 13.9 15.1L15.7 12.7L20 14.5V18C20 19.4 18.8 20.5 17.4 20.4C9.8 19.8 3.7 13.7 3.1 6.1C3 4.7 4.1 3.5 5.5 3.5Z',
        stroke: true,
        strokeWidth: 2,
      },
    ],
  },
  {
    id: 'wd-envelope',
    name: 'Envelope / Mail',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['mail', 'envelope', 'email', 'letter', 'wingdings'],
    paths: [
      { d: 'M3 6H21V18H3Z', stroke: true, strokeWidth: 2 },
      { d: 'M3.5 6.5L12 13L20.5 6.5', stroke: true, strokeWidth: 2 },
    ],
  },
  {
    id: 'wd-folder',
    name: 'Folder',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['folder', 'directory', 'file', 'wingdings'],
    paths: [
      { d: 'M3 6.5C3 5.7 3.7 5 4.5 5H9.5L11.5 7.5H19.5C20.3 7.5 21 8.2 21 9V17.5C21 18.3 20.3 19 19.5 19H4.5C3.7 19 3 18.3 3 17.5Z', stroke: true, strokeWidth: 2 },
    ],
  },
  {
    id: 'wd-document',
    name: 'Document / Page',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['document', 'page', 'file', 'paper', 'wingdings'],
    paths: [
      { d: 'M6 3H14.5L19 7.5V21H6Z', stroke: true, strokeWidth: 2 },
      { d: 'M14 3V8H19', stroke: true, strokeWidth: 1.8 },
      { d: 'M9 12H16', stroke: true, strokeWidth: 1.7 },
      { d: 'M9 15.5H16', stroke: true, strokeWidth: 1.7 },
    ],
  },
  {
    id: 'wd-bell',
    name: 'Bell / Reminder',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['bell', 'alarm', 'notify', 'reminder', 'wingdings'],
    paths: [
      { d: 'M18 15.5H6L7.5 13V10C7.5 7.2 9.4 5 12 5C14.6 5 16.5 7.2 16.5 10V13Z', stroke: true, strokeWidth: 2 },
      { d: 'M10.2 18.5C10.6 19.4 11.2 19.8 12 19.8C12.8 19.8 13.4 19.4 13.8 18.5', stroke: true, strokeWidth: 2 },
    ],
  },
  {
    id: 'wd-hourglass',
    name: 'Hourglass',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['hourglass', 'time', 'wait', 'pending', 'wingdings'],
    paths: [
      { d: 'M6 3.5H18', stroke: true, strokeWidth: 2.1 },
      { d: 'M6 20.5H18', stroke: true, strokeWidth: 2.1 },
      { d: 'M7.5 3.5V7L12 12L16.5 7V3.5', stroke: true, strokeWidth: 1.9 },
      { d: 'M7.5 20.5V17L12 12L16.5 17V20.5', stroke: true, strokeWidth: 1.9 },
    ],
  },
  {
    id: 'wd-smiley',
    name: 'Smiley Face',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['smile', 'happy', 'face', 'smiley', 'wingdings'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M9 9.5A1 1 0 1 1 8.99 9.5Z', fill: true },
      { d: 'M15 9.5A1 1 0 1 1 14.99 9.5Z', fill: true },
      { d: 'M8.2 14.2C9.2 15.8 10.6 16.5 12 16.5C13.4 16.5 14.8 15.8 15.8 14.2', stroke: true, strokeWidth: 2 },
    ],
  },
  {
    id: 'wd-neutral',
    name: 'Neutral Face',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['neutral', 'face', 'meh', 'wingdings'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M9 9.5A1 1 0 1 1 8.99 9.5Z', fill: true },
      { d: 'M15 9.5A1 1 0 1 1 14.99 9.5Z', fill: true },
      { d: 'M8.5 15H15.5', stroke: true, strokeWidth: 2 },
    ],
  },
  {
    id: 'wd-frown',
    name: 'Sad Face',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['sad', 'frown', 'unhappy', 'face', 'wingdings'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M9 9.5A1 1 0 1 1 8.99 9.5Z', fill: true },
      { d: 'M15 9.5A1 1 0 1 1 14.99 9.5Z', fill: true },
      { d: 'M8.2 16C9.2 14.5 10.6 13.8 12 13.8C13.4 13.8 14.8 14.5 15.8 16', stroke: true, strokeWidth: 2 },
    ],
  },
  {
    id: 'wd-flag',
    name: 'Flag',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['flag', 'milestone', 'mark', 'attention', 'wingdings'],
    paths: [
      { d: 'M5.5 21V3.5', stroke: true, strokeWidth: 2.2 },
      { d: 'M5.5 4.5H18.5L15.8 8.7L18.5 13H5.5Z', fill: true },
    ],
  },
  {
    id: 'wd-thumbs-up',
    name: 'Thumbs Up',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['thumb', 'thumbs', 'up', 'approve', 'good', 'like', 'wingdings'],
    paths: [
      { d: 'M7 10.5V20H4V10.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M7 10.5L10.5 4.2C11.4 4.2 12.2 4.9 12.2 5.9V9.5H18.2C19.3 9.5 20.1 10.5 19.9 11.6L18.6 18.2C18.4 19.2 17.5 20 16.5 20H7', stroke: true, strokeWidth: 2 },
    ],
  },
  {
    id: 'wd-thumbs-down',
    name: 'Thumbs Down',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['thumb', 'thumbs', 'down', 'reject', 'bad', 'dislike', 'wingdings'],
    paths: [
      { d: 'M7 4V13.5H4V4Z', stroke: true, strokeWidth: 2 },
      { d: 'M7 13.5L10.5 19.8C11.4 19.8 12.2 19.1 12.2 18.1V14.5H18.2C19.3 14.5 20.1 13.5 19.9 12.4L18.6 5.8C18.4 4.8 17.5 4 16.5 4H7', stroke: true, strokeWidth: 2 },
    ],
  },
  {
    id: 'wd-hand-right',
    name: 'Pointing Right',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['hand', 'point', 'finger', 'right', 'sign here', 'wingdings'],
    paths: [
      { d: 'M3 10.5H11V7.5L12.8 7.5C13.6 7.5 14.2 8.1 14.2 8.9V10.2H20C20.8 10.2 21.4 10.8 21.4 11.6C21.4 12.4 20.8 13 20 13H14.5V16.8C14.5 17.8 13.7 18.6 12.7 18.6H7.5L3 16.5Z', stroke: true, strokeWidth: 1.9 },
    ],
  },
  {
    id: 'wd-sun',
    name: 'Sun / Burst',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['sun', 'light', 'bright', 'day', 'wingdings'],
    paths: [
      { d: 'M12 7.5A4.5 4.5 0 1 1 7.5 12A4.5 4.5 0 0 1 12 7.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M12 2.2V4.5M12 19.5V21.8M2.2 12H4.5M19.5 12H21.8M5 5L6.7 6.7M17.3 17.3L19 19M19 5L17.3 6.7M6.7 17.3L5 19', stroke: true, strokeWidth: 2 },
    ],
  },
  {
    id: 'wd-snowflake',
    name: 'Snowflake',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['snow', 'snowflake', 'cold', 'freeze', 'winter', 'wingdings'],
    paths: [
      { d: 'M12 2.5V21.5M3.8 7.2L20.2 16.8M20.2 7.2L3.8 16.8', stroke: true, strokeWidth: 1.9 },
      { d: 'M9.5 4.8L12 6.8L14.5 4.8M9.5 19.2L12 17.2L14.5 19.2', stroke: true, strokeWidth: 1.7 },
    ],
  },
  {
    id: 'wd-gear',
    name: 'Gear / Wheel',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['gear', 'settings', 'wheel', 'cog', 'wingdings'],
    paths: [
      { d: 'M12 8.5A3.5 3.5 0 1 1 8.5 12A3.5 3.5 0 0 1 12 8.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M12 3V5.2M12 18.8V21M3 12H5.2M18.8 12H21M5.6 5.6L7.2 7.2M16.8 16.8L18.4 18.4M18.4 5.6L16.8 7.2M7.2 16.8L5.6 18.4', stroke: true, strokeWidth: 2.3 },
      { d: 'M12 5A7 7 0 1 1 5 12A7 7 0 0 1 12 5Z', stroke: true, strokeWidth: 1.8 },
    ],
  },
  {
    id: 'wd-spark',
    name: '4-Point Sparkle',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['spark', 'sparkle', 'star', 'ornament', 'wingdings'],
    paths: [
      { d: 'M12 2.5L14.5 9.5L21.5 12L14.5 14.5L12 21.5L9.5 14.5L2.5 12L9.5 9.5Z', fill: true },
    ],
  },
  {
    id: 'wd-pen-nib',
    name: 'Signature Pen Nib',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['pen', 'nib', 'fountain', 'signature', 'sign', 'write', 'wingdings'],
    paths: [
      { d: 'M12 2.5L18.5 11.5L15 17.5H9L5.5 11.5Z', stroke: true, strokeWidth: 1.9 },
      { d: 'M8.2 17.5H15.8V21H8.2Z', stroke: true, strokeWidth: 1.9 },
      { d: 'M12 2.5V10.5', stroke: true, strokeWidth: 1.7 },
      { d: 'M12 10.5A1.3 1.3 0 1 1 10.7 11.8A1.3 1.3 0 0 1 12 10.5Z', fill: true },
    ],
  },
  {
    id: 'wd-ribbon-seal',
    name: 'Ribbon / Seal',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['ribbon', 'seal', 'award', 'certified', 'approved', 'badge', 'wingdings'],
    paths: [
      { d: 'M12 3.2A6.2 6.2 0 1 1 5.8 9.4A6.2 6.2 0 0 1 12 3.2Z', stroke: true, strokeWidth: 2 },
      { d: 'M9.5 9.6L11.2 11.3L14.7 7.7', stroke: true, strokeWidth: 1.9 },
      { d: 'M8.5 14.6L7.2 21.2L12 18.8L16.8 21.2L15.5 14.6', stroke: true, strokeWidth: 1.9 },
    ],
  },
  {
    id: 'wd-arrow-bold-right',
    name: 'Bold Right Arrow',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['arrow', 'bold', 'right', 'forward', 'next', 'block', 'wingdings'],
    paths: [
      { d: 'M3 9.2H13.5V5.2L21.2 12L13.5 18.8V14.8H3Z', fill: true },
    ],
  },
  {
    id: 'wd-arrow-curved',
    name: 'Curved Arrow',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['arrow', 'curved', 'turn', 'forward', 'redo', 'wingdings'],
    paths: [
      { d: 'M4.5 17.5C4.5 10.5 9.5 7.5 18.5 7.5', stroke: true, strokeWidth: 2.3 },
      { d: 'M14.2 3.8L19.2 7.5L14.2 11.2', stroke: true, strokeWidth: 2.3 },
    ],
  },
  {
    id: 'wd-arrow-double',
    name: 'Double Arrow',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['arrow', 'double', 'both', 'bidirectional', 'left', 'right', 'wingdings'],
    paths: [
      { d: 'M4.5 12H19.5', stroke: true, strokeWidth: 2.2 },
      { d: 'M8.5 7.5L3.8 12L8.5 16.5', stroke: true, strokeWidth: 2.2 },
      { d: 'M15.5 7.5L20.2 12L15.5 16.5', stroke: true, strokeWidth: 2.2 },
    ],
  },
  {
    id: 'wd-check-arrow',
    name: 'Check-Arrow',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['check', 'checkmark', 'arrow', 'forward', 'verified', 'next', 'wingdings'],
    paths: [
      { d: 'M3 12.5L7.2 16.8L13.5 8.5H20.2', stroke: true, strokeWidth: 2.2 },
      { d: 'M16.4 5.2L20.6 8.5L16.4 11.8', stroke: true, strokeWidth: 2.2 },
    ],
  },
  {
    id: 'wd-num-1',
    name: 'Circled 1 (①)',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['1', 'one', 'circle', 'number', 'circled', 'step', 'wingdings'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 1.9 },
      { d: 'M10.3 9.4L12.3 7.5V16.5', stroke: true, strokeWidth: 1.9 },
      { d: 'M10 16.5H14.4', stroke: true, strokeWidth: 1.9 },
    ],
  },
  {
    id: 'wd-num-2',
    name: 'Circled 2 (②)',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['2', 'two', 'circle', 'number', 'circled', 'step', 'wingdings'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 1.9 },
      { d: 'M9.3 9.7C9.3 8.1 10.6 7.3 12.1 7.3C13.7 7.3 14.8 8.3 14.8 9.6C14.8 11.1 13.3 12.2 9.4 16.4H15', stroke: true, strokeWidth: 1.9 },
    ],
  },
  {
    id: 'wd-num-3',
    name: 'Circled 3 (③)',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['3', 'three', 'circle', 'number', 'circled', 'step', 'wingdings'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 1.9 },
      { d: 'M9.6 8.4C10.3 7.6 11.2 7.3 12.2 7.3C13.7 7.3 14.7 8.2 14.7 9.4C14.7 10.6 13.7 11.5 12 11.6C13.9 11.8 14.9 12.7 14.9 14.1C14.9 15.6 13.7 16.6 12 16.6C10.8 16.6 9.9 16.2 9.3 15.4', stroke: true, strokeWidth: 1.9 },
    ],
  },
  {
    id: 'wd-num-4',
    name: 'Circled 4 (④)',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['4', 'four', 'circle', 'number', 'circled', 'step', 'wingdings'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 1.9 },
      { d: 'M13.6 16.6V7.4L8.9 13.8H15.3', stroke: true, strokeWidth: 1.9 },
    ],
  },
  {
    id: 'wd-num-5',
    name: 'Circled 5 (⑤)',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['5', 'five', 'circle', 'number', 'circled', 'step', 'wingdings'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 1.9 },
      { d: 'M14.6 7.5H9.9L9.5 11.4C10.2 10.9 11.1 10.7 12 10.7C13.7 10.7 14.9 11.8 14.9 13.6C14.9 15.4 13.6 16.6 11.8 16.6C10.6 16.6 9.7 16.2 9.1 15.4', stroke: true, strokeWidth: 1.9 },
    ],
  },
  {
    id: 'wd-num-6',
    name: 'Circled 6 (⑥)',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['6', 'six', 'circle', 'number', 'circled', 'step', 'wingdings'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 1.9 },
      { d: 'M14.3 8.3C13.7 7.6 12.9 7.3 12 7.3C10.2 7.3 9.2 9.1 9.2 12.2C9.2 15.1 10.3 16.6 12.1 16.6C13.7 16.6 14.9 15.4 14.9 13.7C14.9 12 13.8 11 12.2 11C10.7 11 9.6 11.8 9.3 13', stroke: true, strokeWidth: 1.9 },
    ],
  },
  {
    id: 'wd-num-7',
    name: 'Circled 7 (⑦)',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['7', 'seven', 'circle', 'number', 'circled', 'step', 'wingdings'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 1.9 },
      { d: 'M9.2 7.5H14.9L10.9 16.5', stroke: true, strokeWidth: 1.9 },
    ],
  },
  {
    id: 'wd-num-8',
    name: 'Circled 8 (⑧)',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['8', 'eight', 'circle', 'number', 'circled', 'step', 'wingdings'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 1.9 },
      { d: 'M12 7.3C13.4 7.3 14.4 8.2 14.4 9.4C14.4 10.5 13.4 11.4 12 11.6C10.6 11.4 9.6 10.5 9.6 9.4C9.6 8.2 10.6 7.3 12 7.3Z', stroke: true, strokeWidth: 1.85 },
      { d: 'M12 11.6C13.7 11.8 14.8 12.8 14.8 14.2C14.8 15.6 13.6 16.6 12 16.6C10.4 16.6 9.2 15.6 9.2 14.2C9.2 12.8 10.3 11.8 12 11.6Z', stroke: true, strokeWidth: 1.85 },
    ],
  },
  {
    id: 'wd-num-9',
    name: 'Circled 9 (⑨)',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['9', 'nine', 'circle', 'number', 'circled', 'step', 'wingdings'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 1.9 },
      { d: 'M9.7 15.7C10.3 16.3 11.1 16.6 12 16.6C13.8 16.6 14.8 14.8 14.8 11.7C14.8 8.8 13.7 7.3 11.9 7.3C10.3 7.3 9.1 8.5 9.1 10.2C9.1 11.9 10.2 12.9 11.8 12.9C13.3 12.9 14.4 12.1 14.7 10.9', stroke: true, strokeWidth: 1.9 },
    ],
  },
  {
    id: 'wd-num-10',
    name: 'Circled 10 (⑩)',
    category: 'wingdings',
    equivLabel: 'Wingdings',
    keywords: ['10', 'ten', 'circle', 'number', 'circled', 'step', 'wingdings'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 1.9 },
      { d: 'M7.5 9.6L9 7.9V16.2', stroke: true, strokeWidth: 1.8 },
      { d: 'M13.9 7.8C15.4 7.8 16.3 9.4 16.3 12C16.3 14.6 15.4 16.2 13.9 16.2C12.4 16.2 11.5 14.6 11.5 12C11.5 9.4 12.4 7.8 13.9 7.8Z', stroke: true, strokeWidth: 1.8 },
    ],
  },

  // =========================================================================
  // WEBDINGS EQUIVALENTS
  // =========================================================================
  {
    id: 'web-home',
    name: 'Home / House',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['home', 'house', 'address', 'residence', 'webdings'],
    paths: [
      { d: 'M3.5 11.2L12 3.8L20.5 11.2', stroke: true, strokeWidth: 2.1 },
      { d: 'M6 9.5V20H18V9.5', stroke: true, strokeWidth: 2 },
      { d: 'M10 20V14H14V20', stroke: true, strokeWidth: 1.8 },
    ],
  },
  {
    id: 'web-building',
    name: 'Office Building',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['building', 'office', 'company', 'city', 'webdings'],
    paths: [
      { d: 'M5 20.5V4H15V20.5', stroke: true, strokeWidth: 2 },
      { d: 'M15 9.5H19V20.5', stroke: true, strokeWidth: 2 },
      { d: 'M3 20.5H21', stroke: true, strokeWidth: 2 },
      { d: 'M8 7.5H9.5M11.5 7.5H13M8 11H9.5M11.5 11H13M8 14.5H9.5M11.5 14.5H13', stroke: true, strokeWidth: 1.8 },
    ],
  },
  {
    id: 'web-briefcase',
    name: 'Briefcase',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['briefcase', 'work', 'business', 'job', 'webdings'],
    paths: [
      { d: 'M3.5 8H20.5V19.5H3.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M8.5 8V5.5C8.5 4.7 9.2 4 10 4H14C14.8 4 15.5 4.7 15.5 5.5V8', stroke: true, strokeWidth: 2 },
      { d: 'M3.5 12.5H20.5', stroke: true, strokeWidth: 1.7 },
    ],
  },
  {
    id: 'web-lock',
    name: 'Padlock (Locked)',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['lock', 'secure', 'private', 'confidential', 'webdings'],
    paths: [
      { d: 'M5.5 10.5H18.5V20.5H5.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M8 10.5V7.5C8 5.2 9.8 3.5 12 3.5C14.2 3.5 16 5.2 16 7.5V10.5', stroke: true, strokeWidth: 2 },
      { d: 'M12 14.2V16.8', stroke: true, strokeWidth: 2 },
    ],
  },
  {
    id: 'web-unlock',
    name: 'Padlock (Unlocked)',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['unlock', 'open', 'access', 'webdings'],
    paths: [
      { d: 'M5.5 10.5H18.5V20.5H5.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M8 10.5V7.5C8 5.2 9.8 3.5 12 3.5C14 3.5 15.5 4.8 15.9 6.6', stroke: true, strokeWidth: 2 },
      { d: 'M12 14.2V16.8', stroke: true, strokeWidth: 2 },
    ],
  },
  {
    id: 'web-key',
    name: 'Key',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['key', 'access', 'password', 'webdings'],
    paths: [
      { d: 'M8 10.5A4 4 0 1 1 4 14.5A4 4 0 0 1 8 10.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M11.6 13H20.5V16', stroke: true, strokeWidth: 2 },
      { d: 'M17.5 13V15.5', stroke: true, strokeWidth: 2 },
    ],
  },
  {
    id: 'web-shield-check',
    name: 'Shield Verified',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['shield', 'security', 'verified', 'trust', 'safe', 'webdings'],
    paths: [
      { d: 'M12 3L19.5 6.2V11.5C19.5 16.2 16.3 19.7 12 21.2C7.7 19.7 4.5 16.2 4.5 11.5V6.2Z', stroke: true, strokeWidth: 2 },
      { d: 'M8.5 12.2L11 14.7L15.8 9.6', stroke: true, strokeWidth: 2.1 },
    ],
  },
  {
    id: 'web-search',
    name: 'Magnifying Glass',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['search', 'magnifier', 'zoom', 'inspect', 'find', 'webdings'],
    paths: [
      { d: 'M10.5 4A6.5 6.5 0 1 1 4 10.5A6.5 6.5 0 0 1 10.5 4Z', stroke: true, strokeWidth: 2.1 },
      { d: 'M15.3 15.3L20.2 20.2', stroke: true, strokeWidth: 2.4 },
    ],
  },
  {
    id: 'web-eye',
    name: 'Eye / View',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['eye', 'view', 'inspect', 'review', 'visible', 'webdings'],
    paths: [
      { d: 'M2.5 12C4.8 7.5 8.2 5.5 12 5.5C15.8 5.5 19.2 7.5 21.5 12C19.2 16.5 15.8 18.5 12 18.5C8.2 18.5 4.8 16.5 2.5 12Z', stroke: true, strokeWidth: 2 },
      { d: 'M12 9.5A2.5 2.5 0 1 1 9.5 12A2.5 2.5 0 0 1 12 9.5Z', fill: true },
    ],
  },
  {
    id: 'web-calendar',
    name: 'Calendar / Date',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['calendar', 'date', 'schedule', 'event', 'webdings'],
    paths: [
      { d: 'M4 5.5H20V20H4Z', stroke: true, strokeWidth: 2 },
      { d: 'M4 10H20', stroke: true, strokeWidth: 1.8 },
      { d: 'M8 3.5V7M16 3.5V7', stroke: true, strokeWidth: 2 },
    ],
  },
  {
    id: 'web-clock',
    name: 'Clock / Time',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['clock', 'time', 'watch', 'hour', 'webdings'],
    paths: [
      { d: 'M12 3A9 9 0 1 1 3 12A9 9 0 0 1 12 3Z', stroke: true, strokeWidth: 2 },
      { d: 'M12 7V12L15.5 14', stroke: true, strokeWidth: 2 },
    ],
  },
  {
    id: 'web-pin',
    name: 'Map Pin / Location',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['pin', 'location', 'map', 'gps', 'place', 'webdings'],
    paths: [
      { d: 'M12 21C12 21 18.5 14.8 18.5 9.8C18.5 6.2 15.6 3.2 12 3.2C8.4 3.2 5.5 6.2 5.5 9.8C5.5 14.8 12 21 12 21Z', stroke: true, strokeWidth: 2 },
      { d: 'M12 7.5A2.3 2.3 0 1 1 9.7 9.8A2.3 2.3 0 0 1 12 7.5Z', fill: true },
    ],
  },
  {
    id: 'web-paperclip',
    name: 'Paperclip',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['paperclip', 'attach', 'attachment', 'clip', 'webdings'],
    paths: [
      {
        d: 'M18.5 11.2L10.8 18.9C8.8 20.9 5.5 20.9 3.5 18.9C1.5 16.9 1.5 13.6 3.5 11.6L12.1 3C13.5 1.6 15.8 1.6 17.2 3C18.6 4.4 18.6 6.7 17.2 8.1L8.8 16.5C8.1 17.2 7 17.2 6.3 16.5C5.6 15.8 5.6 14.7 6.3 14L14.2 6.1',
        stroke: true,
        strokeWidth: 2,
      },
    ],
  },
  {
    id: 'web-globe',
    name: 'Globe / World',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['globe', 'world', 'web', 'earth', 'internet', 'webdings'],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M3 12H21', stroke: true, strokeWidth: 1.7 },
      { d: 'M12 2.5C14.8 5.4 16 8.5 16 12C16 15.5 14.8 18.6 12 21.5C9.2 18.6 8 15.5 8 12C8 8.5 9.2 5.4 12 2.5Z', stroke: true, strokeWidth: 1.7 },
    ],
  },
  {
    id: 'web-trophy',
    name: 'Trophy / Award',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['trophy', 'award', 'prize', 'winner', 'webdings'],
    paths: [
      { d: 'M7 4H17V10.5C17 13.3 14.8 15.5 12 15.5C9.2 15.5 7 13.3 7 10.5Z', stroke: true, strokeWidth: 2 },
      { d: 'M7 6H4.2V9.2C4.2 10.6 5.4 11.8 6.8 11.8H7M17 6H19.8V9.2C19.8 10.6 18.6 11.8 17.2 11.8H17', stroke: true, strokeWidth: 1.8 },
      { d: 'M12 15.5V19.5M8.5 19.5H15.5', stroke: true, strokeWidth: 2 },
    ],
  },
  {
    id: 'web-dollar',
    name: 'Currency / Dollar',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['dollar', 'money', 'currency', 'cash', 'paid', 'webdings'],
    paths: [
      { d: 'M12 2.8V21.2', stroke: true, strokeWidth: 2 },
      { d: 'M16.2 7.5C15.5 6.2 14 5.5 12.2 5.5C9.6 5.5 8 6.9 8 8.6C8 10.5 9.7 11.3 12.2 11.9C14.8 12.5 16.5 13.3 16.5 15.4C16.5 17.3 14.7 18.5 12 18.5C9.8 18.5 8.2 17.6 7.5 16.2', stroke: true, strokeWidth: 2.1 },
    ],
  },
  {
    id: 'web-wrench',
    name: 'Wrench / Tools',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['wrench', 'tool', 'repair', 'fix', 'maintenance', 'webdings'],
    paths: [
      {
        d: 'M14.7 5.3C13.6 6.4 13.3 8 13.9 9.4L5.2 18.1C4.4 18.9 4.4 20.1 5.2 20.8C5.9 21.6 7.1 21.6 7.9 20.8L16.6 12.1C18 12.7 19.6 12.4 20.7 11.3C21.8 10.2 22 8.5 21.3 7.1L18.6 9.8L16.2 7.4L18.9 4.7C17.5 4 15.8 4.2 14.7 5.3Z',
        stroke: true,
        strokeWidth: 1.9,
      },
    ],
  },
  {
    id: 'web-bolt',
    name: 'Lightning Bolt',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['lightning', 'bolt', 'flash', 'power', 'fast', 'urgent', 'webdings'],
    paths: [{ d: 'M13.2 2.5L4.5 13.5H11.5L10.3 21.5L19.5 10.5H12.5Z', fill: true }],
  },
  {
    id: 'web-printer',
    name: 'Printer',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['printer', 'print', 'copy', 'office', 'webdings'],
    paths: [
      { d: 'M7 8V3.5H17V8', stroke: true, strokeWidth: 1.9 },
      { d: 'M4 8H20V16.5H17V14H7V16.5H4Z', stroke: true, strokeWidth: 1.9 },
      { d: 'M7 14H17V20.5H7Z', stroke: true, strokeWidth: 1.9 },
    ],
  },
  {
    id: 'web-bookmark',
    name: 'Bookmark',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['bookmark', 'save', 'tag', 'marker', 'webdings'],
    paths: [{ d: 'M6 3.5H18V20.5L12 16L6 20.5Z', stroke: true, strokeWidth: 2 }],
  },
  {
    id: 'web-trash',
    name: 'Trash / Delete',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['trash', 'bin', 'delete', 'remove', 'webdings'],
    paths: [
      { d: 'M4 6.5H20', stroke: true, strokeWidth: 2 },
      { d: 'M9 6.5V4H15V6.5', stroke: true, strokeWidth: 1.9 },
      { d: 'M6.5 6.5L7.5 20H16.5L17.5 6.5', stroke: true, strokeWidth: 2 },
    ],
  },
  {
    id: 'web-airplane',
    name: 'Airplane / Travel',
    category: 'webdings',
    equivLabel: 'Webdings',
    keywords: ['airplane', 'plane', 'flight', 'travel', 'airmail', 'webdings'],
    paths: [
      { d: 'M12 2.5L14 9.5L21 12.5V14.8L14 13.5V18.2L16.5 20V21.5L12 20.2L7.5 21.5V20L10 18.2V13.5L3 14.8V12.5L10 9.5Z', fill: true },
    ],
  },

  // =========================================================================
  // WINGDINGS 2 EQUIVALENTS (CROSS-PLATFORM VECTOR GLYPH MAPPING)
  // =========================================================================
  {
    id: 'wd2-check',
    name: 'Check Mark (Curved)',
    category: 'wingdings2',
    equivLabel: 'Wingdings 2',
    charCode: 'P',
    keywords: [
      'check',
      'checkmark',
      'check mark',
      'curved',
      'tick',
      'box',
      'checkbox',
      'p',
      'capital p',
      'approve',
      'approved',
      'yes',
      'done',
      'ok',
      'pass',
      'verified',
      'wingdings 2',
      'wingdings2',
    ],
    paths: [
      {
        d: 'M 2.2 12.6 C 3.4 11.4, 5.1 11.5, 6.2 12.9 C 7.2 14.2, 8.0 15.8, 8.6 17.2 C 11.2 11.6, 15.4 6.5, 21.6 3.1 C 22.1 2.8, 22.5 3.4, 22.0 3.9 C 16.4 8.6, 12.2 14.3, 9.5 20.6 C 9.1 21.4, 8.0 21.4, 7.6 20.6 C 6.3 17.8, 4.7 15.2, 2.3 13.4 C 1.9 13.1, 1.9 12.8, 2.2 12.6 Z',
        fill: true,
        fillRule: 'nonzero',
      },
    ],
  },
  {
    id: 'wd2-check-heavy',
    name: 'Heavy Checkmark',
    category: 'wingdings2',
    equivLabel: 'Wingdings 2',
    keywords: [
      'check',
      'checkmark',
      'heavy',
      'bold',
      'curved',
      'tick',
      'approve',
      'yes',
      'wingdings 2',
      'wingdings2',
    ],
    paths: [
      {
        d: 'M21.8 4.2C17.4 7.7 13.1 11.9 9.5 15.6C7.6 13.6 5.9 11.7 4.4 10.4C3.3 9.7 1.9 10.9 2.4 12.2C4.2 15.2 6.4 18 8.4 20.1C9.2 21 10.5 20.9 11.2 19.8C14.7 14.6 18.4 9.5 22.1 5C22.4 4.6 22.1 4 21.8 4.2Z',
        fill: true,
      },
    ],
  },
  {
    id: 'wd2-circle-check',
    name: 'Circled Check',
    category: 'wingdings2',
    equivLabel: 'Wingdings 2',
    keywords: [
      'check',
      'checkmark',
      'circle',
      'circled',
      'verified',
      'approve',
      'wingdings 2',
      'wingdings2',
    ],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 2 },
      {
        d: 'M 6.32 12.35 C 7.01 11.65, 8 11.71, 8.64 12.52 C 9.22 13.28, 9.68 14.2, 10.03 15.02 C 11.54 11.77, 13.97 8.81, 17.57 6.84 C 17.86 6.66, 18.09 7.01, 17.8 7.3 C 14.55 10.03, 12.12 13.33, 10.55 16.99 C 10.32 17.45, 9.68 17.45, 9.45 16.99 C 8.69 15.36, 7.77 13.86, 6.37 12.81 C 6.14 12.64, 6.14 12.46, 6.32 12.35 Z',
        fill: true,
        fillRule: 'nonzero',
      },
    ],
  },
  {
    id: 'wd2-ballot-check',
    name: 'Ballot Box (Checked)',
    category: 'wingdings2',
    equivLabel: 'Wingdings 2',
    charCode: 'R',
    keywords: [
      'check',
      'checkmark',
      'tick',
      'box',
      'checkbox',
      'ballot',
      'r',
      'checked',
      'form',
      'wingdings 2',
      'wingdings2',
    ],
    paths: [
      { d: 'M3.5 3.5H20.5V20.5H3.5Z', stroke: true, strokeWidth: 2 },
      {
        d: 'M 5.92 12.37 C 6.67 11.63, 7.72 11.69, 8.4 12.56 C 9.02 13.36, 9.52 14.36, 9.89 15.22 C 11.5 11.75, 14.11 8.59, 17.95 6.48 C 18.26 6.3, 18.51 6.67, 18.2 6.98 C 14.73 9.89, 12.12 13.43, 10.45 17.33 C 10.2 17.83, 9.52 17.83, 9.27 17.33 C 8.47 15.6, 7.47 13.98, 5.99 12.87 C 5.74 12.68, 5.74 12.5, 5.92 12.37 Z',
        fill: true,
        fillRule: 'nonzero',
      },
    ],
  },
  {
    id: 'wd2-ballot-box',
    name: 'Ballot Box (Empty)',
    category: 'wingdings2',
    equivLabel: 'Wingdings 2',
    charCode: 'Q',
    keywords: [
      'box',
      'checkbox',
      'ballot',
      'square',
      'unchecked',
      'empty',
      'q',
      'form',
      'wingdings 2',
      'wingdings2',
    ],
    paths: [{ d: 'M3.5 3.5H20.5V20.5H3.5Z', stroke: true, strokeWidth: 2 }],
  },
  {
    id: 'wd2-ballot-x',
    name: 'Ballot Box (X)',
    category: 'wingdings2',
    equivLabel: 'Wingdings 2',
    charCode: 'S',
    keywords: [
      'box',
      'checkbox',
      'ballot',
      'cross',
      'x',
      'reject',
      's',
      'form',
      'wingdings 2',
      'wingdings2',
    ],
    paths: [
      { d: 'M3.5 3.5H20.5V20.5H3.5Z', stroke: true, strokeWidth: 2 },
      {
        d: 'M 7.13 8.06 C 7.59 7.42, 8.35 7.42, 9.04 8.06 C 11.19 10.03, 13.39 12.23, 16.52 15.71 C 16.93 16.18, 16.29 16.93, 15.71 16.52 C 12.81 13.86, 10.38 11.54, 7.42 8.93 C 7.01 8.58, 6.9 8.35, 7.13 8.06 Z',
        fill: true,
        fillRule: 'nonzero',
      },
      {
        d: 'M 6.95 15.89 C 9.22 12.81, 12.35 9.74, 16.52 7.13 C 16.87 6.9, 17.22 7.3, 16.87 7.71 C 13.51 10.55, 10.72 13.33, 8.11 16.52 C 7.65 17.05, 6.72 16.41, 6.95 15.89 Z',
        fill: true,
        fillRule: 'nonzero',
      },
    ],
  },
  {
    id: 'wd2-cross',
    name: 'Curved Cross (✗)',
    category: 'wingdings2',
    equivLabel: 'Wingdings 2',
    charCode: 'O',
    keywords: [
      'cross',
      'x',
      'curved',
      'cancel',
      'reject',
      'no',
      'close',
      'o',
      'capital o',
      'ballot x',
      'wingdings 2',
      'wingdings2',
    ],
    paths: [
      {
        d: 'M 3.6 5.2 C 4.4 4.1, 5.7 4.1, 6.9 5.2 C 10.6 8.6, 14.4 12.4, 19.8 18.4 C 20.5 19.2, 19.4 20.5, 18.4 19.8 C 13.4 15.2, 9.2 11.2, 4.1 6.7 C 3.4 6.1, 3.2 5.7, 3.6 5.2 Z',
        fill: true,
        fillRule: 'nonzero',
      },
      {
        d: 'M 3.3 18.7 C 7.2 13.4, 12.6 8.1, 19.8 3.6 C 20.4 3.2, 21.0 3.9, 20.4 4.6 C 14.6 9.5, 9.8 14.3, 5.3 19.8 C 4.5 20.7, 2.9 19.6, 3.3 18.7 Z',
        fill: true,
        fillRule: 'nonzero',
      },
    ],
  },
  {
    id: 'wd2-cross-heavy',
    name: 'Heavy Cross (✘)',
    category: 'wingdings2',
    equivLabel: 'Wingdings 2',
    keywords: [
      'cross',
      'x',
      'heavy',
      'bold',
      'reject',
      'no',
      'cancel',
      'wingdings 2',
      'wingdings2',
    ],
    paths: [
      {
        d: 'M3.9 6.2C7.4 9.1 11.7 13.2 18.1 20C18.9 20.8 20.5 19.5 19.8 18.4C15.8 13.3 11.1 8.4 6 3.8C4.9 3 3.1 5.1 3.9 6.2Z',
        fill: true,
      },
      {
        d: 'M5.2 19.6C9 15.2 13.7 10.3 19.9 5.3C20.7 4.5 19.4 3.1 18.3 3.9C12.3 8.4 7.3 13.4 3.4 17.7C2.6 18.7 4.1 20.5 5.2 19.6Z',
        fill: true,
      },
    ],
  },
  {
    id: 'wd2-circle-cross',
    name: 'Circled Cross',
    category: 'wingdings2',
    equivLabel: 'Wingdings 2',
    keywords: [
      'cross',
      'x',
      'circle',
      'circled',
      'fail',
      'reject',
      'error',
      'wingdings 2',
      'wingdings2',
    ],
    paths: [
      { d: 'M12 2.5A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 0 1 12 2.5Z', stroke: true, strokeWidth: 2 },
      {
        d: 'M 7.13 8.06 C 7.59 7.42, 8.35 7.42, 9.04 8.06 C 11.19 10.03, 13.39 12.23, 16.52 15.71 C 16.93 16.18, 16.29 16.93, 15.71 16.52 C 12.81 13.86, 10.38 11.54, 7.42 8.93 C 7.01 8.58, 6.9 8.35, 7.13 8.06 Z',
        fill: true,
        fillRule: 'nonzero',
      },
      {
        d: 'M 6.95 15.89 C 9.22 12.81, 12.35 9.74, 16.52 7.13 C 16.87 6.9, 17.22 7.3, 16.87 7.71 C 13.51 10.55, 10.72 13.33, 8.11 16.52 C 7.65 17.05, 6.72 16.41, 6.95 15.89 Z',
        fill: true,
        fillRule: 'nonzero',
      },
    ],
  },
  {
    id: 'wd2-starburst',
    name: '8-Point Starburst',
    category: 'wingdings2',
    equivLabel: 'Wingdings 2',
    keywords: ['star', 'starburst', 'sparkle', 'seal', 'burst', 'wingdings 2', 'wingdings2'],
    paths: [
      {
        d: 'M12 2L14.2 7.2L19.1 4.9L16.8 9.8L22 12L16.8 14.2L19.1 19.1L14.2 16.8L12 22L9.8 16.8L4.9 19.1L7.2 14.2L2 12L7.2 9.8L4.9 4.9L9.8 7.2Z',
        fill: true,
      },
    ],
  },
  {
    id: 'wd2-hand-left',
    name: 'Pointing Left',
    category: 'wingdings2',
    equivLabel: 'Wingdings 2',
    charCode: 'C',
    keywords: ['hand', 'point', 'left', 'finger', 'c', 'wingdings 2', 'wingdings2'],
    paths: [
      {
        d: 'M21 10.5H13V7.5H11.2C10.4 7.5 9.8 8.1 9.8 8.9V10.2H4C3.2 10.2 2.6 10.8 2.6 11.6C2.6 12.4 3.2 13 4 13H9.5V16.8C9.5 17.8 10.3 18.6 11.3 18.6H16.5L21 16.5Z',
        stroke: true,
        strokeWidth: 1.9,
      },
    ],
  },
  {
    id: 'wd2-hand-right',
    name: 'Pointing Right',
    category: 'wingdings2',
    equivLabel: 'Wingdings 2',
    charCode: 'D',
    keywords: ['hand', 'point', 'right', 'finger', 'sign here', 'd', 'wingdings 2', 'wingdings2'],
    paths: [
      {
        d: 'M3 10.5H11V7.5H12.8C13.6 7.5 14.2 8.1 14.2 8.9V10.2H20C20.8 10.2 21.4 10.8 21.4 11.6C21.4 12.4 20.8 13 20 13H14.5V16.8C14.5 17.8 13.7 18.6 12.7 18.6H7.5L3 16.5Z',
        stroke: true,
        strokeWidth: 1.9,
      },
    ],
  },
];

export function getStampSymbolById(symbolId?: string): StampSymbolDef | undefined {
  if (!symbolId) return undefined;
  if (symbolId === PLAIN_CHECK_SYMBOL.id) return PLAIN_CHECK_SYMBOL;
  return STAMP_SYMBOLS.find((s) => s.id === symbolId);
}

/**
 * Searches STAMP_SYMBOLS with tokenized, case-insensitive indexing across
 * symbol name, font library label (Wingdings / Wingdings 2 / Webdings),
 * character code mapping (e.g., "P"), and keyword tags.
 */
export function searchStampSymbols(
  query: string,
  category: 'all' | StampSymbolCategory = 'all'
): StampSymbolDef[] {
  const inCategory = STAMP_SYMBOLS.filter(
    (s) => category === 'all' || s.category === category
  );
  const q = query.trim().toLowerCase();
  if (!q) return inCategory;

  const compactQ = q.replace(/\s+/g, '');
  const tokens = q.split(/\s+/).filter(Boolean);

  const scored: Array<{ sym: StampSymbolDef; score: number; idx: number }> = [];

  inCategory.forEach((sym, idx) => {
    const nameLower = sym.name.toLowerCase();
    const equivLower = (sym.equivLabel || '').toLowerCase();
    const equivCompact = equivLower.replace(/\s+/g, '');
    const catLower = sym.category.toLowerCase();
    const charLower = (sym.charCode || '').toLowerCase();
    const kwLowers = sym.keywords.map((k) => k.toLowerCase());
    const haystack = [
      nameLower,
      nameLower.replace(/\s+/g, ''),
      equivLower,
      equivCompact,
      catLower,
      charLower,
      ...kwLowers,
      ...kwLowers.map((k) => k.replace(/\s+/g, '')),
    ];

    const matchesAllTokens =
      tokens.every((tok) => {
        const tokCompact = tok.replace(/\s+/g, '');
        return haystack.some((h) => h.includes(tok) || (tokCompact && h.includes(tokCompact)));
      }) || haystack.some((h) => h.includes(compactQ));

    if (!matchesAllTokens) return;

    let score = 0;
    if (charLower && (q === charLower || q === `key ${charLower}`)) score += 120;
    if (nameLower === q) score += 100;
    else if (nameLower.startsWith(q)) score += 60;
    else if (nameLower.includes(q)) score += 35;

    if (kwLowers.some((k) => k === q || k === compactQ)) score += 80;
    else if (kwLowers.some((k) => k.startsWith(q))) score += 40;

    if (equivLower === q || equivCompact === compactQ) score += 50;

    scored.push({ sym, score, idx });
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.map((entry) => entry.sym);
}

/**
 * Resolves a proprietary Microsoft symbol font name + character key
 * (e.g., Wingdings 2 + "P") into a cross-platform vector StampSymbolDef.
 * Ensures macOS, Linux, and Windows never fall back to plain ASCII text.
 */
export function resolveProprietarySymbolGlyph(
  fontFamily: string,
  charCode: string
): StampSymbolDef | undefined {
  const fam = fontFamily.trim().toLowerCase().replace(/['"\s_-]+/g, '');
  const code = charCode.trim();
  if (!fam || !code) return undefined;

  let targetCategory: StampSymbolCategory | null = null;
  if (fam.includes('wingdings2')) {
    targetCategory = 'wingdings2';
  } else if (fam.includes('webdings')) {
    targetCategory = 'webdings';
  } else if (fam.includes('wingdings')) {
    targetCategory = 'wingdings';
  }
  if (!targetCategory) return undefined;

  return STAMP_SYMBOLS.find(
    (s) => s.category === targetCategory && s.charCode === code
  );
}

export function renderStampSymbolSvgMarkup(
  symbol: StampSymbolDef,
  color: string,
  size = 24
): string {
  const safeColor = !color || color === 'transparent' ? '#0F172A' : color;
  const escColor = safeColor.replace(/"/g, '');
  const inner = symbol.paths
    .map((p) => {
      const attrs: string[] = [`d="${p.d}"`];
      attrs.push(`fill="${p.fill ? escColor : 'none'}"`);
      if (p.fill) attrs.push(`fill-rule="${p.fillRule || 'nonzero'}"`);
      if (p.stroke) {
        attrs.push(`stroke="${escColor}"`);
        attrs.push(`stroke-width="${p.strokeWidth ?? 2}"`);
        attrs.push('stroke-linecap="round"');
        attrs.push('stroke-linejoin="round"');
      } else {
        attrs.push('stroke="none"');
      }
      return `<path ${attrs.join(' ')}/>`;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24">${inner}</svg>`;
}

/**
 * Cross-platform Canvas 2D vector path renderer using Path2D.
 * Renders directly from SVG path geometry without relying on OS-installed
 * proprietary fonts (Wingdings, Wingdings 2, Webdings) or async SVG image decoding.
 */
export function drawStampSymbolToCanvas2D(
  ctx: CanvasRenderingContext2D,
  symbol: StampSymbolDef,
  color: string,
  x = 0,
  y = 0,
  size = 24,
  opacity = 1
): boolean {
  if (typeof Path2D === 'undefined') return false;
  const safeColor = !color || color === 'transparent' ? '#0F172A' : color;
  const scale = Math.max(0.01, size) / 24;
  ctx.save();
  try {
    ctx.globalAlpha *= Math.max(0, Math.min(1, opacity));
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const p of symbol.paths) {
      const path = new Path2D(p.d);
      if (p.fill) {
        ctx.fillStyle = safeColor;
        ctx.fill(path, p.fillRule || 'nonzero');
      }
      if (p.stroke) {
        ctx.strokeStyle = safeColor;
        ctx.lineWidth = p.strokeWidth ?? 2;
        ctx.stroke(path);
      }
    }
    return true;
  } catch {
    return false;
  } finally {
    ctx.restore();
  }
}

export async function rasterizeStampSymbolToPngBytes(
  symbol: StampSymbolDef,
  color: string,
  pixelSize = 512
): Promise<Uint8Array | null> {
  if (typeof document === 'undefined') return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = pixelSize;
    canvas.height = pixelSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.clearRect(0, 0, pixelSize, pixelSize);

    // Primary safeguard: synchronous Path2D vector rendering (immune to font/SVG-image issues)
    let rendered = drawStampSymbolToCanvas2D(ctx, symbol, color, 0, 0, pixelSize, 1);

    // Secondary safeguard: pure-SVG data URL rasterization
    if (!rendered) {
      const svg = renderStampSymbolSvgMarkup(symbol, color, pixelSize);
      const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = svgUrl;
      });
      ctx.clearRect(0, 0, pixelSize, pixelSize);
      ctx.drawImage(img, 0, 0, pixelSize, pixelSize);
      rendered = true;
    }

    if (!rendered) return null;
    const dataUrl = canvas.toDataURL('image/png');
    const base64 = dataUrl.split(',')[1];
    if (!base64) return null;
    return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export function stampColorToRgba(
  color: string | undefined,
  opacity: number | undefined,
  fallback = '#0F172A'
): string {
  const c = (color || fallback).trim();
  if (!c || c === 'transparent') return 'transparent';
  const op = Math.max(0, Math.min(1, opacity ?? 1));
  if (op <= 0) return 'transparent';
  const clean = c.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : clean;
  if (/^[0-9a-fA-F]{6}$/.test(full)) {
    const r = parseInt(full.slice(0, 2), 16);
    const g = parseInt(full.slice(2, 4), 16);
    const b = parseInt(full.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${op})`;
  }
  return c;
}


