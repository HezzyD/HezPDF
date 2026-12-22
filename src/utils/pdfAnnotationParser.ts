import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFObjectCopier,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  decodePDFRawStream,
  drawObject,
  popGraphicsState,
  pushGraphicsState,
} from 'pdf-lib';
import {
  AnnotationStyle,
  LineCapAlign,
  LineCapStyle,
  LineStyle,
  PdfBlendMode,
  RichTextRun,
  TextAlignment,
} from '../types/pdf';
import { createPdfJsLoadingTask, ensurePdfJsWorkerConfigured } from './pdfJsConfig';
import { normalizeRuns } from './richText';
import {
  STANDARD_PDF_FONT_COURIER,
  STANDARD_PDF_FONT_HELVETICA,
  STANDARD_PDF_FONT_TIMES,
} from './styleCapabilities';

export type PdfMatrix = [number, number, number, number, number, number];

export const IDENTITY_MATRIX: PdfMatrix = [1, 0, 0, 1, 0, 0];

export function normalizeOrthoDeg(deg: number): 0 | 90 | 180 | 270 {
  if (!Number.isFinite(deg)) return 0;
  const m = (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
  if (m === 90 || m === 180 || m === 270) return m;
  return 0;
}

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function toHexByte(n: number): string {
  const clamped = Math.max(0, Math.min(255, Math.round(n * 255)));
  return clamped.toString(16).padStart(2, '0');
}

function toHexByte255(n: number): string {
  const clamped = Math.max(0, Math.min(255, Math.round(n)));
  return clamped.toString(16).padStart(2, '0');
}

export function rgbArrayToHex(nums: number[]): string | null {
  if (nums.length === 1) {
    const g = toHexByte(clamp01(nums[0]));
    return `#${g}${g}${g}`.toUpperCase();
  }
  if (nums.length === 3) {
    return `#${toHexByte(clamp01(nums[0]))}${toHexByte(clamp01(nums[1]))}${toHexByte(clamp01(nums[2]))}`.toUpperCase();
  }
  if (nums.length === 4) {
    const [c, m, y, k] = nums.map(clamp01);
    const r = (1 - c) * (1 - k);
    const g = (1 - m) * (1 - k);
    const b = (1 - y) * (1 - k);
    return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`.toUpperCase();
  }
  return null;
}

export interface ParsedPdfColorArray {
  presence: 'missing' | 'empty' | 'color';
  hex: string | null;
}

export function parsePdfColorArray(
  val: unknown,
  resolve: (v: unknown) => unknown
): ParsedPdfColorArray {
  const resolved = resolve(val);
  if (!(resolved instanceof PDFArray)) {
    return { presence: 'missing', hex: null };
  }
  if (resolved.size() === 0) {
    return { presence: 'empty', hex: null };
  }
  const nums: number[] = [];
  for (let i = 0; i < resolved.size(); i++) {
    const item = resolve(resolved.get(i));
    if (item instanceof PDFNumber) {
      nums.push(item.asNumber());
    }
  }
  const hex = rgbArrayToHex(nums);
  if (!hex) return { presence: 'empty', hex: null };
  return { presence: 'color', hex };
}

const CSS_NAMED_COLORS: Record<string, string> = {
  black: '#000000',
  white: '#FFFFFF',
  red: '#FF0000',
  lime: '#00FF00',
  green: '#008000',
  blue: '#0000FF',
  yellow: '#FFFF00',
  cyan: '#00FFFF',
  aqua: '#00FFFF',
  magenta: '#FF00FF',
  fuchsia: '#FF00FF',
  silver: '#C0C0C0',
  gray: '#808080',
  grey: '#808080',
  darkgray: '#A9A9A9',
  darkgrey: '#A9A9A9',
  lightgray: '#D3D3D3',
  lightgrey: '#D3D3D3',
  maroon: '#800000',
  olive: '#808000',
  purple: '#800080',
  teal: '#008080',
  navy: '#000080',
  orange: '#FFA500',
  brown: '#A52A2A',
  pink: '#FFC0CB',
  gold: '#FFD700',
  darkred: '#8B0000',
  darkblue: '#00008B',
  darkgreen: '#006400',
};

export function parseCssColorToHex(
  raw: string | undefined
): { hex: string; opacity?: number } | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (s === 'transparent' || s === 'none') {
    return { hex: 'transparent', opacity: 0 };
  }
  if (CSS_NAMED_COLORS[s]) {
    return { hex: CSS_NAMED_COLORS[s] };
  }
  if (s.startsWith('#')) {
    const body = s.slice(1);
    if (/^[0-9a-f]{3}$/.test(body)) {
      const hex = `#${body[0]}${body[0]}${body[1]}${body[1]}${body[2]}${body[2]}`.toUpperCase();
      return { hex };
    }
    if (/^[0-9a-f]{6}$/.test(body)) {
      return { hex: `#${body}`.toUpperCase() };
    }
    if (/^[0-9a-f]{8}$/.test(body)) {
      const alpha = parseInt(body.slice(6, 8), 16) / 255;
      return {
        hex: `#${body.slice(0, 6)}`.toUpperCase(),
        opacity: Math.round(clamp01(alpha) * 100) / 100,
      };
    }
    return null;
  }

  const rgbMatch = s.match(
    /^rgba?\(\s*([+-]?[\d.]+%?)\s*[,\s]\s*([+-]?[\d.]+%?)\s*[,\s]\s*([+-]?[\d.]+%?)(?:\s*[,/]\s*([+-]?[\d.]+%?))?\s*\)$/
  );
  if (rgbMatch) {
    const parseCh = (tok: string): number => {
      if (tok.endsWith('%')) {
        return (parseFloat(tok.slice(0, -1)) / 100) * 255;
      }
      return parseFloat(tok);
    };
    const r = parseCh(rgbMatch[1]);
    const g = parseCh(rgbMatch[2]);
    const b = parseCh(rgbMatch[3]);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
    const hex = `#${toHexByte255(r)}${toHexByte255(g)}${toHexByte255(b)}`.toUpperCase();
    if (rgbMatch[4] !== undefined) {
      const rawA = rgbMatch[4].endsWith('%')
        ? parseFloat(rgbMatch[4].slice(0, -1)) / 100
        : parseFloat(rgbMatch[4]);
      if (Number.isFinite(rawA)) {
        return { hex, opacity: Math.round(clamp01(rawA) * 100) / 100 };
      }
    }
    return { hex };
  }

  return null;
}

export function normalizeLineEndings(s: string): string {
  return s.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function decodePdfTextRaw(obj: unknown): string {
  if (obj instanceof PDFString || obj instanceof PDFHexString) {
    // Handle PDF 2.0 UTF-8 BOM (EF BB BF) which pdf-lib v1.17 does not decode natively
    try {
      const bytes = obj.asBytes();
      if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        return new TextDecoder('utf-8').decode(bytes.subarray(3));
      }
    } catch {
      // Fall through to standard pdf-lib decoder
    }
    return obj.decodeText();
  }
  if (obj instanceof PDFName) {
    return obj.decodeText();
  }
  return '';
}

export function decodePdfTextNormalized(obj: unknown): string {
  return normalizeLineEndings(decodePdfTextRaw(obj));
}

export function decodePdfNameHex(raw: string): string {
  return raw.replace(/^\//, '').replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) => {
    const code = parseInt(hex, 16);
    return Number.isFinite(code) ? String.fromCharCode(code) : '';
  });
}

export function classifyPdfFontName(rawFontName: string | undefined): {
  fontFamily?: string;
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic';
} {
  if (!rawFontName) return {};
  const decoded = decodePdfNameHex(rawFontName)
    .replace(/^[A-Z]{6}\+/, '')
    .trim();
  if (!decoded) return {};

  const lower = decoded.toLowerCase();
  const compact = lower.replace(/['"\s_-]+/g, '');

  let fontFamily: string | undefined;
  const isSans =
    lower.includes('sans') ||
    lower.includes('helv') ||
    lower.includes('arial') ||
    lower.includes('calibri') ||
    lower.includes('verdana') ||
    lower.includes('tahoma') ||
    lower.includes('segoe') ||
    lower.includes('roboto') ||
    lower.includes('inter') ||
    lower.includes('open sans') ||
    lower.includes('trebuchet') ||
    lower.includes('myriad') ||
    lower.includes('frutiger') ||
    lower.includes('gothic') ||
    /^he(lv|bo|ob|bi)$/.test(compact);

  if (
    lower.includes('cour') ||
    lower.includes('mono') ||
    lower.includes('consolas') ||
    lower.includes('monaco') ||
    lower.includes('menlo') ||
    lower.includes('fixed') ||
    /^co(ur|bo|ob|bi)$/.test(compact)
  ) {
    fontFamily = STANDARD_PDF_FONT_COURIER;
  } else if (
    !isSans &&
    (lower.includes('times') ||
      lower.includes('serif') ||
      lower.includes('georgia') ||
      lower.includes('garamond') ||
      lower.includes('cambria') ||
      lower.includes('palatino') ||
      lower.includes('bookman') ||
      lower.includes('century') ||
      lower.includes('minion') ||
      /^ti(ro|bo|it|bi)$/.test(compact))
  ) {
    fontFamily = STANDARD_PDF_FONT_TIMES;
  } else if (isSans) {
    fontFamily = STANDARD_PDF_FONT_HELVETICA;
  }

  let fontWeight: 'normal' | 'bold' | undefined;
  if (
    lower.includes('bold') ||
    lower.includes('demi') ||
    lower.includes('heavy') ||
    lower.includes('black') ||
    lower.includes('semibold') ||
    /^(he|ti|co)bo$/.test(compact) ||
    /^(he|ti|co)bi$/.test(compact) ||
    /(?:[-,_ ]|^)(bd|bi)$/.test(lower) ||
    /(?:arial|times|cour|calibri|verdana|tahoma|segoe)(?:bd|bi)$/.test(compact)
  ) {
    fontWeight = 'bold';
  }

  let fontStyle: 'normal' | 'italic' | undefined;
  if (
    lower.includes('italic') ||
    lower.includes('oblique') ||
    lower.includes('slant') ||
    /^(he|co)ob$/.test(compact) ||
    /^tiit$/.test(compact) ||
    /^(he|ti|co)bi$/.test(compact) ||
    /(?:[-,_ ]|^)(it|ob|bi)$/.test(lower) ||
    /(?:arial|times|cour|calibri|verdana|tahoma|segoe)(?:i|it|bi|z)$/.test(compact)
  ) {
    fontStyle = 'italic';
  }

  return { fontFamily, fontWeight, fontStyle };
}

export function extractFontResourceMap(
  resourcesVal: unknown,
  resolve: (v: unknown) => unknown
): Map<string, string> {
  const map = new Map<string, string>();
  const resDict = resolve(resourcesVal);
  if (!(resDict instanceof PDFDict)) return map;
  const fontDict = resolve(resDict.get(PDFName.of('Font')));
  if (!(fontDict instanceof PDFDict)) return map;

  for (const [keyObj, valRef] of fontDict.entries()) {
    const alias = decodePdfNameHex(keyObj.decodeText());
    const fObj = resolve(valRef);
    if (fObj instanceof PDFDict) {
      const baseFont = resolve(fObj.get(PDFName.of('BaseFont')));
      if (baseFont instanceof PDFName) {
        map.set(alias, decodePdfNameHex(baseFont.decodeText()));
      } else {
        const desc = resolve(fObj.get(PDFName.of('FontDescriptor')));
        if (desc instanceof PDFDict) {
          const fn = resolve(desc.get(PDFName.of('FontName')));
          if (fn instanceof PDFName) {
            map.set(alias, decodePdfNameHex(fn.decodeText()));
          }
        }
      }
    }
  }
  return map;
}

export interface ParsedDaResult {
  fontAlias?: string;
  rawFontName?: string;
  fontSize?: number;
  shrinkToFit?: boolean;
  textColor?: string;
  strokeColor?: string;
  fontFamily?: string;
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic';
  charScaleX?: number;
  letterSpacing?: number;
  wordSpacing?: number;
  lineWidth?: number;
}

type StreamToken =
  | { kind: 'num'; value: number }
  | { kind: 'name'; value: string }
  | { kind: 'str'; value: string }
  | { kind: 'op'; value: string }
  | { kind: 'array'; items: StreamToken[] };

function isWhitespaceCode(c: number): boolean {
  return c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
}

function isDelimiterCode(c: number): boolean {
  return (
    c === 40 || // (
    c === 41 || // )
    c === 60 || // <
    c === 62 || // >
    c === 91 || // [
    c === 93 || // ]
    c === 123 || // {
    c === 125 || // }
    c === 47 || // /
    c === 37 // %
  );
}

function decodePdfLiteralString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    i++;
    if (i >= raw.length) break;
    const esc = raw[i];
    if (esc === 'n') out += '\n';
    else if (esc === 'r') out += '\r';
    else if (esc === 't') out += '\t';
    else if (esc === 'b') out += '\b';
    else if (esc === 'f') out += '\f';
    else if (esc === '\r') {
      if (raw[i + 1] === '\n') i++;
    } else if (esc === '\n') {
      // line continuation
    } else if (esc >= '0' && esc <= '7') {
      let oct = esc;
      if (i + 1 < raw.length && raw[i + 1] >= '0' && raw[i + 1] <= '7') {
        oct += raw[++i];
        if (i + 1 < raw.length && raw[i + 1] >= '0' && raw[i + 1] <= '7') {
          oct += raw[++i];
        }
      }
      out += String.fromCharCode(parseInt(oct, 8) & 0xff);
    } else {
      out += esc;
    }
  }
  return out;
}

function decodePdfHexStringText(hexRaw: string): string {
  const clean = hexRaw.replace(/[^0-9A-Fa-f]/g, '');
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out;
  }
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 32 && b <= 126) {
      out += String.fromCharCode(b);
    } else if (b === 9 || b === 10 || b === 13) {
      out += String.fromCharCode(b);
    } else if (b >= 160) {
      out += String.fromCharCode(b);
    }
  }
  return out;
}

function tokenizePdfContentStream(src: string): StreamToken[] {
  const tokens: StreamToken[] = [];
  const len = src.length;
  let i = 0;

  const readToken = (): StreamToken | null => {
    while (i < len) {
      const c = src.charCodeAt(i);
      if (isWhitespaceCode(c)) {
        i++;
        continue;
      }
      if (c === 37) {
        // % comment until EOL
        while (i < len && src.charCodeAt(i) !== 10 && src.charCodeAt(i) !== 13) i++;
        continue;
      }
      break;
    }
    if (i >= len) return null;

    const c = src.charCodeAt(i);

    if (c === 40) {
      // Literal string (...)
      i++;
      let depth = 1;
      let raw = '';
      while (i < len && depth > 0) {
        const ch = src[i++];
        if (ch === '\\') {
          raw += ch;
          if (i < len) raw += src[i++];
          continue;
        }
        if (ch === '(') {
          depth++;
          raw += ch;
        } else if (ch === ')') {
          depth--;
          if (depth > 0) raw += ch;
        } else {
          raw += ch;
        }
      }
      return { kind: 'str', value: decodePdfLiteralString(raw) };
    }

    if (c === 60) {
      if (src.charCodeAt(i + 1) === 60) {
        // Dictionary << ... >> — skip balanced dict cleanly
        i += 2;
        let depth = 1;
        while (i < len && depth > 0) {
          if (src.charCodeAt(i) === 60 && src.charCodeAt(i + 1) === 60) {
            depth++;
            i += 2;
          } else if (src.charCodeAt(i) === 62 && src.charCodeAt(i + 1) === 62) {
            depth--;
            i += 2;
          } else if (src.charCodeAt(i) === 40) {
            // Skip literal string inside dict
            readToken();
          } else {
            i++;
          }
        }
        return { kind: 'op', value: '__DICT__' };
      }
      // Hex string <...>
      i++;
      const start = i;
      while (i < len && src.charCodeAt(i) !== 62) i++;
      const hex = src.slice(start, i);
      if (i < len) i++;
      return { kind: 'str', value: decodePdfHexStringText(hex) };
    }

    if (c === 91) {
      // Array [...]
      i++;
      const items: StreamToken[] = [];
      while (i < len) {
        while (i < len && isWhitespaceCode(src.charCodeAt(i))) i++;
        if (i >= len) break;
        if (src.charCodeAt(i) === 93) {
          i++;
          break;
        }
        const tok = readToken();
        if (!tok) break;
        items.push(tok);
      }
      return { kind: 'array', items };
    }

    if (c === 93 || c === 62 || c === 41 || c === 123 || c === 125) {
      i++;
      return { kind: 'op', value: src[i - 1] };
    }

    if (c === 47) {
      // Name /Foo
      i++;
      const start = i;
      while (i < len && !isWhitespaceCode(src.charCodeAt(i)) && !isDelimiterCode(src.charCodeAt(i))) {
        i++;
      }
      return { kind: 'name', value: decodePdfNameHex(src.slice(start, i)) };
    }

    const start = i;
    while (i < len && !isWhitespaceCode(src.charCodeAt(i)) && !isDelimiterCode(src.charCodeAt(i))) {
      i++;
    }
    const word = src.slice(start, i);
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(word)) {
      const n = parseFloat(word);
      if (Number.isFinite(n)) {
        return { kind: 'num', value: n };
      }
    }
    return { kind: 'op', value: word };
  };

  while (i < len) {
    const tok = readToken();
    if (!tok) break;
    tokens.push(tok);
  }
  return tokens;
}

function popNums(stack: StreamToken[], count: number): number[] | null {
  if (stack.length < count) return null;
  const nums: number[] = [];
  for (let i = stack.length - count; i < stack.length; i++) {
    const t = stack[i];
    if (t.kind !== 'num') return null;
    nums.push(t.value);
  }
  return nums;
}

function collectTrailingNums(stack: StreamToken[], maxCount = 4): number[] {
  const nums: number[] = [];
  for (let i = stack.length - 1; i >= 0 && nums.length < maxCount; i--) {
    const t = stack[i];
    if (t.kind === 'num') {
      nums.unshift(t.value);
    } else {
      break;
    }
  }
  return nums;
}

export function parseDefaultAppearance(
  da: string,
  fontMap?: Map<string, string>
): ParsedDaResult {
  const result: ParsedDaResult = {};
  if (!da || !da.trim()) return result;

  const tokens = tokenizePdfContentStream(da);
  const operands: StreamToken[] = [];

  for (const tok of tokens) {
    if (tok.kind !== 'op') {
      operands.push(tok);
      continue;
    }

    const op = tok.value;
    if (op === 'Tf' && operands.length >= 2) {
      const szTok = operands[operands.length - 1];
      const nameTok = operands[operands.length - 2];
      if (nameTok.kind === 'name' && szTok.kind === 'num') {
        result.fontAlias = nameTok.value;
        const resolvedName = fontMap?.get(nameTok.value) || nameTok.value;
        result.rawFontName = resolvedName;
        const classified = classifyPdfFontName(resolvedName);
        if (!classified.fontFamily && resolvedName !== nameTok.value) {
          const fallbackCls = classifyPdfFontName(nameTok.value);
          if (fallbackCls.fontFamily) classified.fontFamily = fallbackCls.fontFamily;
          if (!classified.fontWeight && fallbackCls.fontWeight) classified.fontWeight = fallbackCls.fontWeight;
          if (!classified.fontStyle && fallbackCls.fontStyle) classified.fontStyle = fallbackCls.fontStyle;
        }
        if (classified.fontFamily) result.fontFamily = classified.fontFamily;
        if (classified.fontWeight) result.fontWeight = classified.fontWeight;
        if (classified.fontStyle) result.fontStyle = classified.fontStyle;

        const sz = Math.abs(szTok.value);
        if (sz === 0) {
          result.shrinkToFit = true;
        } else if (sz >= 1 && sz <= 500) {
          result.fontSize = Math.round(sz * 100) / 100;
        }
      }
    } else if (op === 'rg') {
      const nums = popNums(operands, 3);
      if (nums) {
        const hex = rgbArrayToHex(nums);
        if (hex) result.textColor = hex;
      }
    } else if (op === 'g') {
      const nums = popNums(operands, 1);
      if (nums) {
        const hex = rgbArrayToHex(nums);
        if (hex) result.textColor = hex;
      }
    } else if (op === 'k') {
      const nums = popNums(operands, 4);
      if (nums) {
        const hex = rgbArrayToHex(nums);
        if (hex) result.textColor = hex;
      }
    } else if (op === 'sc' || op === 'scn') {
      const nums = collectTrailingNums(operands, 4);
      const hex = rgbArrayToHex(nums);
      if (hex) result.textColor = hex;
    } else if (op === 'RG') {
      const nums = popNums(operands, 3);
      if (nums) {
        const hex = rgbArrayToHex(nums);
        if (hex) result.strokeColor = hex;
      }
    } else if (op === 'G') {
      const nums = popNums(operands, 1);
      if (nums) {
        const hex = rgbArrayToHex(nums);
        if (hex) result.strokeColor = hex;
      }
    } else if (op === 'K') {
      const nums = popNums(operands, 4);
      if (nums) {
        const hex = rgbArrayToHex(nums);
        if (hex) result.strokeColor = hex;
      }
    } else if (op === 'SC' || op === 'SCN') {
      const nums = collectTrailingNums(operands, 4);
      const hex = rgbArrayToHex(nums);
      if (hex) result.strokeColor = hex;
    } else if (op === 'Tz') {
      const nums = popNums(operands, 1);
      if (nums && nums[0] >= 25 && nums[0] <= 300) {
        result.charScaleX = Math.round(nums[0]);
      }
    } else if (op === 'Tc') {
      const nums = popNums(operands, 1);
      if (nums && nums[0] >= -5 && nums[0] <= 24) {
        result.letterSpacing = Math.round(nums[0] * 100) / 100;
      }
    } else if (op === 'Tw') {
      const nums = popNums(operands, 1);
      if (nums && nums[0] >= -5 && nums[0] <= 36) {
        result.wordSpacing = Math.round(nums[0] * 100) / 100;
      }
    } else if (op === 'w') {
      const nums = popNums(operands, 1);
      if (nums && nums[0] >= 0 && nums[0] <= 20) {
        result.lineWidth = nums[0];
      }
    }

    operands.length = 0;
  }

  return result;
}

export interface ParsedCssTextStyle {
  fontFamily?: string;
  rawFontFamily?: string;
  fontSize?: number;
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic';
  textColor?: string;
  textOpacity?: number;
  textHighlightColor?: string;
  underline?: boolean;
  strikethrough?: boolean;
  textAlign?: TextAlignment;
  lineHeight?: number;
  lineHeightPt?: number;
  letterSpacing?: number;
  wordSpacing?: number;
  textScript?: 'normal' | 'superscript' | 'subscript';
  charScaleX?: number;
}

function parseCssLengthToPt(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  const m = s.match(/^([+-]?(?:\d+\.?\d*|\.\d+))\s*(pt|px|in|mm|cm)?$/);
  if (!m) return null;
  const val = parseFloat(m[1]);
  if (!Number.isFinite(val)) return null;
  const unit = m[2] || 'pt';
  if (unit === 'pt') return val;
  if (unit === 'px') return val * 0.75;
  if (unit === 'in') return val * 72;
  if (unit === 'mm') return (val * 72) / 25.4;
  if (unit === 'cm') return (val * 72) / 2.54;
  return val;
}

export function parseCssStyleDeclarations(cssText: string | undefined): ParsedCssTextStyle {
  const out: ParsedCssTextStyle = {};
  if (!cssText || !cssText.trim()) return out;

  const decls = cssText.split(';');
  for (const decl of decls) {
    const colonIdx = decl.indexOf(':');
    if (colonIdx <= 0) continue;
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    const val = decl.slice(colonIdx + 1).trim();
    if (!val) continue;

    if (prop === 'font') {
      // Shorthand: [font-style] [font-variant] [font-weight] font-size[/line-height] font-family
      const sizeMatch = val.match(
        /([+-]?(?:\d+\.?\d*|\.\d+)(?:pt|px|in|mm|cm)?)(?:\s*\/\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:pt|px|%)?))?\s+(.+)$/i
      );
      if (sizeMatch) {
        const prefix = val.slice(0, sizeMatch.index ?? 0).toLowerCase();
        if (/\b(italic|oblique)\b/.test(prefix)) out.fontStyle = 'italic';
        if (/\b(bold|bolder|[6-9]00)\b/.test(prefix)) out.fontWeight = 'bold';

        const pt = parseCssLengthToPt(sizeMatch[1]);
        if (pt !== null && pt >= 1 && pt <= 500) {
          out.fontSize = Math.round(pt * 100) / 100;
        }
        if (sizeMatch[2]) {
          const lhStr = sizeMatch[2].trim();
          if (lhStr.endsWith('%')) {
            const pct = parseFloat(lhStr) / 100;
            if (Number.isFinite(pct) && pct >= 0.7 && pct <= 3) {
              out.lineHeight = Math.round(pct * 100) / 100;
            }
          } else if (/(pt|px|in|mm|cm)$/i.test(lhStr)) {
            const lhPt = parseCssLengthToPt(lhStr);
            if (lhPt !== null && lhPt > 0) out.lineHeightPt = lhPt;
          } else {
            const ratio = parseFloat(lhStr);
            if (Number.isFinite(ratio) && ratio >= 0.7 && ratio <= 3) {
              out.lineHeight = Math.round(ratio * 100) / 100;
            }
          }
        }
        const rawFam = sizeMatch[3].trim();
        if (rawFam) out.rawFontFamily = rawFam;
        const famCls = classifyPdfFontName(sizeMatch[3]);
        if (famCls.fontFamily) out.fontFamily = famCls.fontFamily;
        if (!out.fontWeight && famCls.fontWeight) out.fontWeight = famCls.fontWeight;
        if (!out.fontStyle && famCls.fontStyle) out.fontStyle = famCls.fontStyle;
      }
    } else if (prop === 'font-family') {
      out.rawFontFamily = val;
      const famCls = classifyPdfFontName(val);
      if (famCls.fontFamily) out.fontFamily = famCls.fontFamily;
      if (!out.fontWeight && famCls.fontWeight) out.fontWeight = famCls.fontWeight;
      if (!out.fontStyle && famCls.fontStyle) out.fontStyle = famCls.fontStyle;
    } else if (prop === 'font-size') {
      const pt = parseCssLengthToPt(val);
      if (pt !== null && pt >= 1 && pt <= 500) {
        out.fontSize = Math.round(pt * 100) / 100;
      }
    } else if (prop === 'font-weight') {
      const lw = val.toLowerCase();
      if (lw === 'bold' || lw === 'bolder') {
        out.fontWeight = 'bold';
      } else if (lw === 'normal' || lw === 'lighter') {
        out.fontWeight = 'normal';
      } else {
        const num = parseInt(lw, 10);
        if (Number.isFinite(num)) {
          out.fontWeight = num >= 600 ? 'bold' : 'normal';
        }
      }
    } else if (prop === 'font-style') {
      const ls = val.toLowerCase();
      if (ls === 'italic' || ls === 'oblique') out.fontStyle = 'italic';
      else if (ls === 'normal') out.fontStyle = 'normal';
    } else if (prop === 'color') {
      const parsed = parseCssColorToHex(val);
      if (parsed && parsed.hex !== 'transparent') {
        out.textColor = parsed.hex;
        if (parsed.opacity !== undefined) out.textOpacity = parsed.opacity;
      }
    } else if (prop === 'background-color' || prop === 'background') {
      const parsed = parseCssColorToHex(val);
      if (parsed) {
        out.textHighlightColor = parsed.hex;
      }
    } else if (prop === 'text-align') {
      const la = val.toLowerCase();
      if (la === 'left' || la === 'start') out.textAlign = 'left';
      else if (la === 'center') out.textAlign = 'center';
      else if (la === 'right' || la === 'end') out.textAlign = 'right';
      else if (la === 'justify') out.textAlign = 'justify';
    } else if (prop === 'text-decoration' || prop === 'text-decoration-line') {
      const ld = val.toLowerCase();
      if (ld.includes('underline')) out.underline = true;
      if (ld.includes('line-through')) out.strikethrough = true;
      if (ld === 'none') {
        out.underline = false;
        out.strikethrough = false;
      }
    } else if (prop === 'line-height') {
      const ll = val.toLowerCase();
      if (ll.endsWith('%')) {
        const pct = parseFloat(ll) / 100;
        if (Number.isFinite(pct) && pct >= 0.7 && pct <= 3) {
          out.lineHeight = Math.round(pct * 100) / 100;
        }
      } else if (/(pt|px|in|mm|cm)$/i.test(ll)) {
        const pt = parseCssLengthToPt(ll);
        if (pt !== null && pt > 0) out.lineHeightPt = pt;
      } else if (ll !== 'normal') {
        const ratio = parseFloat(ll);
        if (Number.isFinite(ratio) && ratio >= 0.7 && ratio <= 3) {
          out.lineHeight = Math.round(ratio * 100) / 100;
        }
      }
    } else if (prop === 'letter-spacing') {
      const pt = parseCssLengthToPt(val);
      if (pt !== null && pt >= -3 && pt <= 16) {
        out.letterSpacing = Math.round(pt * 100) / 100;
      }
    } else if (prop === 'word-spacing') {
      const pt = parseCssLengthToPt(val);
      if (pt !== null && pt >= -3 && pt <= 24) {
        out.wordSpacing = Math.round(pt * 100) / 100;
      }
    } else if (prop === 'vertical-align') {
      const lv = val.toLowerCase();
      if (lv === 'super') out.textScript = 'superscript';
      else if (lv === 'sub') out.textScript = 'subscript';
      else if (lv === 'baseline' || lv === 'normal') out.textScript = 'normal';
    } else if (prop === 'font-stretch') {
      const pctMatch = val.match(/^([\d.]+)%$/);
      if (pctMatch) {
        const pct = parseFloat(pctMatch[1]);
        if (Number.isFinite(pct) && pct >= 50 && pct <= 200) {
          out.charScaleX = Math.round(pct);
        }
      }
    }
  }

  if (out.lineHeight === undefined && out.lineHeightPt !== undefined && out.fontSize && out.fontSize > 0) {
    const ratio = out.lineHeightPt / out.fontSize;
    if (ratio >= 0.8 && ratio <= 3) {
      out.lineHeight = Math.round(ratio * 100) / 100;
    }
  }

  return out;
}

export interface ParsedRichContent {
  text: string;
  runs: RichTextRun[];
  textAlign?: TextAlignment;
  dominantStyle: ParsedCssTextStyle;
}

function cssStyleToRunOverride(css: ParsedCssTextStyle): Partial<AnnotationStyle> | undefined {
  const s: Partial<AnnotationStyle> = {};
  let has = false;
  if (css.fontFamily !== undefined) {
    s.fontFamily = css.fontFamily;
    has = true;
  }
  if (css.fontSize !== undefined) {
    s.fontSize = css.fontSize;
    has = true;
  }
  if (css.fontWeight !== undefined) {
    s.fontWeight = css.fontWeight;
    has = true;
  }
  if (css.fontStyle !== undefined) {
    s.fontStyle = css.fontStyle;
    has = true;
  }
  if (css.textColor !== undefined) {
    s.textColor = css.textColor;
    has = true;
  }
  if (css.textOpacity !== undefined) {
    s.textOpacity = css.textOpacity;
    has = true;
  }
  if (css.textHighlightColor !== undefined) {
    s.textHighlightColor = css.textHighlightColor;
    has = true;
  }
  if (css.underline !== undefined) {
    s.underline = css.underline;
    has = true;
  }
  if (css.strikethrough !== undefined) {
    s.strikethrough = css.strikethrough;
    has = true;
  }
  if (css.letterSpacing !== undefined) {
    s.letterSpacing = css.letterSpacing;
    has = true;
  }
  if (css.wordSpacing !== undefined) {
    s.wordSpacing = css.wordSpacing;
    has = true;
  }
  if (css.textScript !== undefined) {
    s.textScript = css.textScript;
    has = true;
  }
  if (css.charScaleX !== undefined) {
    s.charScaleX = css.charScaleX;
    has = true;
  }
  return has ? s : undefined;
}

function computeDominantStyleFromRuns(
  runs: RichTextRun[],
  baseCss: ParsedCssTextStyle
): ParsedCssTextStyle {
  const weighted = <T,>(getter: (r: RichTextRun) => T | undefined): T | undefined => {
    const counts = new Map<T, number>();
    for (const run of runs) {
      const trimmedLen = run.text.replace(/\s+/g, '').length;
      if (trimmedLen === 0) continue;
      const val = getter(run);
      if (val === undefined) continue;
      counts.set(val, (counts.get(val) || 0) + trimmedLen);
    }
    let best: T | undefined;
    let bestCount = 0;
    counts.forEach((cnt, val) => {
      if (cnt > bestCount) {
        bestCount = cnt;
        best = val;
      }
    });
    return best;
  };

  return {
    ...baseCss,
    fontFamily: weighted((r) => r.style?.fontFamily) ?? baseCss.fontFamily,
    fontSize: weighted((r) => r.style?.fontSize) ?? baseCss.fontSize,
    fontWeight: weighted((r) => r.style?.fontWeight) ?? baseCss.fontWeight,
    fontStyle: weighted((r) => r.style?.fontStyle) ?? baseCss.fontStyle,
    textColor: weighted((r) => r.style?.textColor) ?? baseCss.textColor,
    textOpacity: weighted((r) => r.style?.textOpacity) ?? baseCss.textOpacity,
    underline: weighted((r) => r.style?.underline) ?? baseCss.underline,
    strikethrough: weighted((r) => r.style?.strikethrough) ?? baseCss.strikethrough,
    letterSpacing: weighted((r) => r.style?.letterSpacing) ?? baseCss.letterSpacing,
    wordSpacing: weighted((r) => r.style?.wordSpacing) ?? baseCss.wordSpacing,
    charScaleX: weighted((r) => r.style?.charScaleX) ?? baseCss.charScaleX,
  };
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&amp;/gi, '&');
}

function parseRichContentFallback(
  rcXml: string,
  baseCss: ParsedCssTextStyle
): ParsedRichContent | null {
  const styleStack: ParsedCssTextStyle[] = [{ ...baseCss }];
  const runs: RichTextRun[] = [];
  const rawFontFamilyWeights = new Map<string, number>();
  let textAlign: TextAlignment | undefined = baseCss.textAlign;
  let blockCount = 0;

  // Tokenize XML tags and text segments safely without executing any markup
  const tagRegex = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>|([^<]+)/g;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(rcXml)) !== null) {
    const [, isClose, rawTag, attrs, textNode] = match;
    if (textNode !== undefined) {
      const cleaned = normalizeLineEndings(decodeXmlEntities(textNode));
      if (cleaned) {
        const curStyle = styleStack[styleStack.length - 1];
        const trimmedLen = cleaned.replace(/\s+/g, '').length;
        if (trimmedLen > 0 && curStyle.rawFontFamily) {
          rawFontFamilyWeights.set(
            curStyle.rawFontFamily,
            (rawFontFamilyWeights.get(curStyle.rawFontFamily) || 0) + trimmedLen
          );
        }
        const runStyle = cssStyleToRunOverride(curStyle);
        runs.push(runStyle ? { text: cleaned, style: runStyle } : { text: cleaned });
      }
      continue;
    }

    const tag = rawTag.toLowerCase();
    const selfClosing = /\/\s*$/.test(attrs || '') || tag === 'br';

    if (isClose) {
      if (styleStack.length > 1) styleStack.pop();
      continue;
    }

    if (tag === 'br') {
      const curStyle = styleStack[styleStack.length - 1];
      const runStyle = cssStyleToRunOverride(curStyle);
      runs.push(runStyle ? { text: '\n', style: runStyle } : { text: '\n' });
      continue;
    }

    const parent = styleStack[styleStack.length - 1];
    const next: ParsedCssTextStyle = { ...parent };

    const styleAttrMatch = (attrs || '').match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (styleAttrMatch) {
      const parsed = parseCssStyleDeclarations(styleAttrMatch[1] ?? styleAttrMatch[2] ?? '');
      Object.assign(next, parsed);
      if (parsed.textAlign && !textAlign) textAlign = parsed.textAlign;
    }

    if (tag === 'b' || tag === 'strong') next.fontWeight = 'bold';
    else if (tag === 'i' || tag === 'em') next.fontStyle = 'italic';
    else if (tag === 'u') next.underline = true;
    else if (tag === 's' || tag === 'strike' || tag === 'del') next.strikethrough = true;
    else if (tag === 'sup') next.textScript = 'superscript';
    else if (tag === 'sub') next.textScript = 'subscript';
    else if (tag === 'font') {
      const colorM = (attrs || '').match(/\bcolor\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (colorM) {
        const c = parseCssColorToHex(colorM[1] ?? colorM[2]);
        if (c && c.hex !== 'transparent') next.textColor = c.hex;
      }
      const faceM = (attrs || '').match(/\bface\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (faceM) {
        const faceVal = (faceM[1] ?? faceM[2] ?? '').trim();
        if (faceVal) next.rawFontFamily = faceVal;
        const cls = classifyPdfFontName(faceVal);
        if (cls.fontFamily) next.fontFamily = cls.fontFamily;
      }
    }

    if (tag === 'p' || tag === 'div') {
      if (blockCount > 0) {
        const runStyle = cssStyleToRunOverride(next);
        runs.push(runStyle ? { text: '\n', style: runStyle } : { text: '\n' });
      }
      blockCount++;
      if (next.textAlign && !textAlign) textAlign = next.textAlign;
    }

    if (!selfClosing) {
      styleStack.push(next);
    }
  }

  const normalized = normalizeRuns(runs);
  const text = normalized.map((r) => r.text).join('');
  if (!text && normalized.length === 0) return null;
  const dominantStyle = computeDominantStyleFromRuns(normalized, baseCss);
  let bestRawFontFamily: string | undefined;
  let bestRawWeight = 0;
  rawFontFamilyWeights.forEach((w, fam) => {
    if (w > bestRawWeight) {
      bestRawWeight = w;
      bestRawFontFamily = fam;
    }
  });
  if (bestRawFontFamily) dominantStyle.rawFontFamily = bestRawFontFamily;
  if (textAlign) dominantStyle.textAlign = textAlign;
  return { text, runs: normalized, textAlign, dominantStyle };
}

export function parseRichContent(
  rcXml: string | undefined,
  baseCss: ParsedCssTextStyle = {}
): ParsedRichContent | null {
  if (!rcXml || !rcXml.trim()) return null;

  // Strip XML declaration/processing instructions for clean parsing
  const cleanedXml = rcXml.replace(/<\?[\s\S]*?\?>/g, '').trim();
  if (!cleanedXml) return null;

  if (typeof DOMParser !== 'undefined') {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(cleanedXml, 'text/xml');
      const parseErr = doc.getElementsByTagName('parsererror');
      if (parseErr.length === 0 && doc.documentElement) {
        const runs: RichTextRun[] = [];
        const rawFontFamilyWeights = new Map<string, number>();
        let textAlign: TextAlignment | undefined = baseCss.textAlign;
        let blockCount = 0;

        const walk = (node: Node, inherited: ParsedCssTextStyle) => {
          if (node.nodeType === 3) {
            const raw = normalizeLineEndings(node.nodeValue || '');
            if (raw) {
              const trimmedLen = raw.replace(/\s+/g, '').length;
              if (trimmedLen > 0 && inherited.rawFontFamily) {
                rawFontFamilyWeights.set(
                  inherited.rawFontFamily,
                  (rawFontFamilyWeights.get(inherited.rawFontFamily) || 0) + trimmedLen
                );
              }
              const runStyle = cssStyleToRunOverride(inherited);
              runs.push(runStyle ? { text: raw, style: runStyle } : { text: raw });
            }
            return;
          }
          if (node.nodeType !== 1) return;
          const el = node as Element;
          const tag = el.localName.toLowerCase();

          if (tag === 'br') {
            const runStyle = cssStyleToRunOverride(inherited);
            runs.push(runStyle ? { text: '\n', style: runStyle } : { text: '\n' });
            return;
          }

          const next: ParsedCssTextStyle = { ...inherited };
          const styleAttr = el.getAttribute('style');
          if (styleAttr) {
            const parsed = parseCssStyleDeclarations(styleAttr);
            Object.assign(next, parsed);
            if (parsed.textAlign && !textAlign) textAlign = parsed.textAlign;
          }
          const alignAttr = el.getAttribute('align');
          if (alignAttr && !textAlign) {
            const la = alignAttr.toLowerCase();
            if (la === 'left' || la === 'center' || la === 'right' || la === 'justify') {
              textAlign = la;
              next.textAlign = la;
            }
          }

          if (tag === 'b' || tag === 'strong') next.fontWeight = 'bold';
          else if (tag === 'i' || tag === 'em') next.fontStyle = 'italic';
          else if (tag === 'u') next.underline = true;
          else if (tag === 's' || tag === 'strike' || tag === 'del') next.strikethrough = true;
          else if (tag === 'sup') next.textScript = 'superscript';
          else if (tag === 'sub') next.textScript = 'subscript';
          else if (tag === 'font') {
            const colorAttr = el.getAttribute('color');
            if (colorAttr) {
              const c = parseCssColorToHex(colorAttr);
              if (c && c.hex !== 'transparent') next.textColor = c.hex;
            }
            const faceAttr = el.getAttribute('face');
            if (faceAttr) {
              const trimmedFace = faceAttr.trim();
              if (trimmedFace) next.rawFontFamily = trimmedFace;
              const cls = classifyPdfFontName(faceAttr);
              if (cls.fontFamily) next.fontFamily = cls.fontFamily;
            }
          }

          if (tag === 'p' || tag === 'div') {
            if (blockCount > 0) {
              const runStyle = cssStyleToRunOverride(next);
              runs.push(runStyle ? { text: '\n', style: runStyle } : { text: '\n' });
            }
            blockCount++;
          }

          for (let i = 0; i < el.childNodes.length; i++) {
            walk(el.childNodes[i], next);
          }
        };

        walk(doc.documentElement, { ...baseCss });
        const normalized = normalizeRuns(runs);
        const text = normalized.map((r) => r.text).join('');
        if (text || normalized.length > 0) {
          const dominantStyle = computeDominantStyleFromRuns(normalized, baseCss);
          let bestRawFontFamily: string | undefined;
          let bestRawWeight = 0;
          rawFontFamilyWeights.forEach((w, fam) => {
            if (w > bestRawWeight) {
              bestRawWeight = w;
              bestRawFontFamily = fam;
            }
          });
          if (bestRawFontFamily) dominantStyle.rawFontFamily = bestRawFontFamily;
          if (textAlign) dominantStyle.textAlign = textAlign;
          return { text, runs: normalized, textAlign, dominantStyle };
        }
      }
    } catch {
      // Fall through to safe regex/tag parser
    }
  }

  return parseRichContentFallback(cleanedXml, baseCss);
}

export function composePdfMatrix(inner: PdfMatrix, outer: PdfMatrix): PdfMatrix {
  const [a1, b1, c1, d1, e1, f1] = inner;
  const [a2, b2, c2, d2, e2, f2] = outer;
  return [
    a2 * a1 + c2 * b1,
    b2 * a1 + d2 * b1,
    a2 * c1 + c2 * d1,
    b2 * c1 + d2 * d1,
    a2 * e1 + c2 * f1 + e2,
    b2 * e1 + d2 * f1 + f2,
  ];
}

function applyPdfMatrix(m: PdfMatrix, x: number, y: number): { x: number; y: number } {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

function matrixBaselineCcwDeg(m: PdfMatrix): 0 | 90 | 180 | 270 | undefined {
  const ax = m[0];
  const ay = m[1];
  if (Math.hypot(ax, ay) < 1e-6) return undefined;
  const deg = (Math.atan2(ay, ax) * 180) / Math.PI;
  const norm = ((deg % 360) + 360) % 360;
  const nearest = normalizeOrthoDeg(norm);
  const diff = Math.min(Math.abs(norm - nearest), 360 - Math.abs(norm - nearest));
  if (diff <= 15) return nearest;
  return normalizeOrthoDeg(norm);
}

export interface ParsedAppearanceInfo {
  hasAppearance: boolean;
  bboxToRectScaleX: number;
  bboxToRectScaleY: number;
  apMatrixCcwDeg?: 0 | 90 | 180 | 270;
  hasTextOps: boolean;
  dominantTextFontSizePt?: number;
  dominantTextColor?: string;
  dominantTextOpacity?: number;
  dominantFontFamily?: string;
  dominantRawFontName?: string;
  dominantFontWeight?: 'normal' | 'bold';
  dominantFontStyle?: 'normal' | 'italic';
  dominantTextCcwDeg?: 0 | 90 | 180 | 270;
  dominantCharScaleX?: number;
  firstTextOriginPdf?: { x: number; y: number };
  visualLineCount: number;
  estimatedLineHeight?: number;
  extractedTextLines: string[];
  hasVisibleStroke: boolean;
  strokeColor?: string;
  strokeOpacity?: number;
  strokeWidth?: number;
  strokeLineStyle?: LineStyle;
  hasVisibleFill: boolean;
  fillColor?: string;
  fillOpacity?: number;
}

function inferLineStyleFromDashArray(dashArr: number[], strokeWidth: number): LineStyle {
  if (!dashArr || dashArr.length === 0) return 'solid';
  const on = dashArr[0];
  if (!Number.isFinite(on) || on <= 0) return 'solid';
  if (on <= Math.max(1.8, strokeWidth * 1.15)) return 'dotted';
  return 'dashed';
}

export function parseBorderStyle(
  dict: PDFDict,
  resolve: (v: unknown) => unknown
): {
  explicitWidth?: number;
  lineStyle?: LineStyle;
  hasBorderDict: boolean;
} {
  const bsDict = resolve(dict.get(PDFName.of('BS')));
  if (bsDict instanceof PDFDict) {
    let explicitWidth: number | undefined;
    const wVal = resolve(bsDict.get(PDFName.of('W')));
    if (wVal instanceof PDFNumber) {
      explicitWidth = Math.max(0, Math.min(20, wVal.asNumber()));
    }
    const sVal = resolve(bsDict.get(PDFName.of('S')));
    const sName = sVal instanceof PDFName ? decodePdfNameHex(sVal.decodeText()) : '';
    let lineStyle: LineStyle = 'solid';
    if (sName === 'D') {
      const dVal = resolve(bsDict.get(PDFName.of('D')));
      const dashNums: number[] = [];
      if (dVal instanceof PDFArray) {
        for (let i = 0; i < dVal.size(); i++) {
          const item = resolve(dVal.get(i));
          if (item instanceof PDFNumber) dashNums.push(item.asNumber());
        }
      }
      lineStyle =
        dashNums.length > 0
          ? inferLineStyleFromDashArray(dashNums, explicitWidth ?? 1.5)
          : 'dashed';
    }
    return { explicitWidth, lineStyle, hasBorderDict: true };
  }

  const borderVal = resolve(dict.get(PDFName.of('Border')));
  if (borderVal instanceof PDFArray && borderVal.size() >= 3) {
    const wItem = resolve(borderVal.get(2));
    const explicitWidth =
      wItem instanceof PDFNumber ? Math.max(0, Math.min(20, wItem.asNumber())) : undefined;
    let lineStyle: LineStyle = 'solid';
    if (borderVal.size() >= 4) {
      const dashItem = resolve(borderVal.get(3));
      if (dashItem instanceof PDFArray && dashItem.size() > 0) {
        const dashNums: number[] = [];
        for (let i = 0; i < dashItem.size(); i++) {
          const item = resolve(dashItem.get(i));
          if (item instanceof PDFNumber) dashNums.push(item.asNumber());
        }
        lineStyle = inferLineStyleFromDashArray(dashNums, explicitWidth ?? 1.5);
      }
    }
    return { explicitWidth, lineStyle, hasBorderDict: true };
  }

  return { hasBorderDict: false };
}

export function mapPdfLineEndingToCap(
  leName: string,
  hasInteriorFill: boolean
): { cap: LineCapStyle; align?: LineCapAlign } {
  switch (leName) {
    case 'OpenArrow':
      return { cap: 'open-arrow', align: 'edge' };
    case 'ClosedArrow':
      return { cap: 'closed-arrow', align: 'edge' };
    case 'ROpenArrow':
      return { cap: 'reverse-open-arrow', align: 'edge' };
    case 'RClosedArrow':
      return { cap: 'reverse-closed-arrow', align: 'edge' };
    case 'Circle':
      return { cap: hasInteriorFill ? 'dot' : 'open-dot', align: 'center' };
    case 'Square':
      return { cap: 'square', align: 'center' };
    case 'Diamond':
      return { cap: 'diamond', align: 'center' };
    case 'Butt':
      return { cap: 'tick', align: 'center' };
    case 'Slash':
      return { cap: 'arch-slash', align: 'center' };
    case 'None':
    default:
      return { cap: 'none' };
  }
}

function decodeStreamToLatin1(stream: PDFStream): string | null {
  try {
    let bytes: Uint8Array;
    if (stream instanceof PDFRawStream) {
      bytes = decodePDFRawStream(stream).decode();
    } else {
      bytes = stream.getContents();
    }
    if (!bytes || bytes.length === 0) return null;
    // Cap decoding to 256KB for safety against gigantic embedded image/vector streams
    const maxLen = Math.min(bytes.length, 262144);
    let out = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < maxLen; i += CHUNK) {
      const slice = bytes.subarray(i, Math.min(maxLen, i + CHUNK));
      out += String.fromCharCode(...slice);
    }
    return out;
  } catch {
    return null;
  }
}

function readNumArrayFromDict(
  val: unknown,
  resolve: (v: unknown) => unknown
): number[] {
  const arr = resolve(val);
  if (!(arr instanceof PDFArray)) return [];
  const out: number[] = [];
  for (let i = 0; i < arr.size(); i++) {
    const item = resolve(arr.get(i));
    if (item instanceof PDFNumber) out.push(item.asNumber());
  }
  return out;
}

export function parseAppearanceStream(
  annotDict: PDFDict,
  rectNums: number[],
  pdfDoc: PDFDocument,
  resolve: (v: unknown) => unknown,
  fallbackFontMap?: Map<string, string>
): ParsedAppearanceInfo {
  const empty: ParsedAppearanceInfo = {
    hasAppearance: false,
    bboxToRectScaleX: 1,
    bboxToRectScaleY: 1,
    hasTextOps: false,
    visualLineCount: 0,
    extractedTextLines: [],
    hasVisibleStroke: false,
    hasVisibleFill: false,
  };

  const apDict = resolve(annotDict.get(PDFName.of('AP')));
  if (!(apDict instanceof PDFDict)) return empty;

  let nObj = resolve(apDict.get(PDFName.of('N')));
  if (nObj instanceof PDFDict && !(nObj instanceof PDFStream)) {
    // Sub-dictionary of appearance states keyed by /AS
    const asVal = resolve(annotDict.get(PDFName.of('AS')));
    const asKey = asVal instanceof PDFName ? asVal : undefined;
    if (asKey) {
      nObj = resolve(nObj.get(asKey));
    } else {
      // Try first stream entry
      for (const [, v] of nObj.entries()) {
        const candidate = resolve(v);
        if (candidate instanceof PDFStream) {
          nObj = candidate;
          break;
        }
      }
    }
  }

  if (!(nObj instanceof PDFStream)) return empty;

  const streamDict = nObj.dict;
  const bbox = readNumArrayFromDict(streamDict.get(PDFName.of('BBox')), resolve);
  const matNums = readNumArrayFromDict(streamDict.get(PDFName.of('Matrix')), resolve);
  const apMatrix: PdfMatrix =
    matNums.length >= 6
      ? [matNums[0], matNums[1], matNums[2], matNums[3], matNums[4], matNums[5]]
      : [...IDENTITY_MATRIX];

  let fitMatrix: PdfMatrix = [...IDENTITY_MATRIX];
  let bboxToRectScaleX = 1;
  let bboxToRectScaleY = 1;

  if (bbox.length >= 4 && rectNums.length >= 4) {
    const rxMin = Math.min(rectNums[0], rectNums[2]);
    const rxMax = Math.max(rectNums[0], rectNums[2]);
    const ryMin = Math.min(rectNums[1], rectNums[3]);
    const ryMax = Math.max(rectNums[1], rectNums[3]);
    const rectW = rxMax - rxMin;
    const rectH = ryMax - ryMin;

    const corners = [
      applyPdfMatrix(apMatrix, bbox[0], bbox[1]),
      applyPdfMatrix(apMatrix, bbox[2], bbox[1]),
      applyPdfMatrix(apMatrix, bbox[2], bbox[3]),
      applyPdfMatrix(apMatrix, bbox[0], bbox[3]),
    ];
    const txMin = Math.min(...corners.map((p) => p.x));
    const txMax = Math.max(...corners.map((p) => p.x));
    const tyMin = Math.min(...corners.map((p) => p.y));
    const tyMax = Math.max(...corners.map((p) => p.y));
    const tbW = txMax - txMin;
    const tbH = tyMax - tyMin;

    if (tbW > 1e-4 && tbH > 1e-4 && rectW > 1e-4 && rectH > 1e-4) {
      bboxToRectScaleX = rectW / tbW;
      bboxToRectScaleY = rectH / tbH;
      fitMatrix = [
        bboxToRectScaleX,
        0,
        0,
        bboxToRectScaleY,
        rxMin - txMin * bboxToRectScaleX,
        ryMin - tyMin * bboxToRectScaleY,
      ];
    }
  }

  const rootCtm = composePdfMatrix(apMatrix, fitMatrix);
  const apMatrixCcwDeg = matrixBaselineCcwDeg(apMatrix);

  interface GraphicsState {
    ctm: PdfMatrix;
    fillColor: string | null;
    strokeColor: string | null;
    fillOpacity: number | null;
    strokeOpacity: number | null;
    lineWidth: number;
    dashArray: number[];
    fontAlias: string | null;
    fontSize: number;
    charScaleX: number;
    leading: number;
  }

  interface TextSample {
    weight: number;
    fontSizePt: number;
    color: string | null;
    opacity: number | null;
    fontFamily?: string;
    rawFontName?: string;
    fontWeight?: 'normal' | 'bold';
    fontStyle?: 'normal' | 'italic';
    ccwDeg?: 0 | 90 | 180 | 270;
    charScaleX: number;
    perpCoord: number;
    alongCoord: number;
    text: string;
  }

  const textSamples: TextSample[] = [];
  let firstTextOriginPdf: { x: number; y: number } | undefined;
  const paintState: {
    stroke: {
      color?: string;
      opacity?: number;
      width?: number;
      lineStyle?: LineStyle;
    } | null;
    fill: { color?: string; opacity?: number } | null;
  } = {
    stroke: null,
    fill: null,
  };

  const interpretFormStream = (
    formStream: PDFStream,
    initialCtm: PdfMatrix,
    depth: number
  ) => {
    if (depth > 2) return;
    const contentText = decodeStreamToLatin1(formStream);
    if (!contentText) return;

    const fDict = formStream.dict;
    const resVal = fDict.get(PDFName.of('Resources'));
    const localFonts = extractFontResourceMap(resVal, resolve);
    const mergedFonts = new Map<string, string>(fallbackFontMap || []);
    localFonts.forEach((v, k) => mergedFonts.set(k, v));

    const extGStateMap = new Map<string, { ca?: number; CA?: number }>();
    const resDict = resolve(resVal);
    const xObjectDict =
      resDict instanceof PDFDict ? resolve(resDict.get(PDFName.of('XObject'))) : undefined;
    if (resDict instanceof PDFDict) {
      const gsDict = resolve(resDict.get(PDFName.of('ExtGState')));
      if (gsDict instanceof PDFDict) {
        for (const [kObj, vRef] of gsDict.entries()) {
          const gsObj = resolve(vRef);
          if (gsObj instanceof PDFDict) {
            const caObj = resolve(gsObj.get(PDFName.of('ca')));
            const CAObj = resolve(gsObj.get(PDFName.of('CA')));
            extGStateMap.set(decodePdfNameHex(kObj.decodeText()), {
              ca: caObj instanceof PDFNumber ? clamp01(caObj.asNumber()) : undefined,
              CA: CAObj instanceof PDFNumber ? clamp01(CAObj.asNumber()) : undefined,
            });
          }
        }
      }
    }

    const tokens = tokenizePdfContentStream(contentText);
    const stack: GraphicsState[] = [];
    let gs: GraphicsState = {
      ctm: [...initialCtm],
      fillColor: null,
      strokeColor: null,
      fillOpacity: null,
      strokeOpacity: null,
      lineWidth: 1,
      dashArray: [],
      fontAlias: null,
      fontSize: 0,
      charScaleX: 100,
      leading: 0,
    };

    let inText = false;
    let tm: PdfMatrix = [...IDENTITY_MATRIX];
    let tlm: PdfMatrix = [...IDENTITY_MATRIX];
    const operands: StreamToken[] = [];

    const recordTextShow = (shownText: string) => {
      const cleanWeight = Math.max(1, shownText.replace(/\s+/g, '').length);
      const total = composePdfMatrix(tm, gs.ctm);
      const vertScale = Math.hypot(total[2], total[3]);
      const horizScale = Math.hypot(total[0], total[1]);
      const effFontSizePt = Math.abs(gs.fontSize) * vertScale;
      if (!Number.isFinite(effFontSizePt) || effFontSizePt < 0.5) return;

      const ccwDeg = matrixBaselineCcwDeg(total);
      const resolvedBase = gs.fontAlias ? mergedFonts.get(gs.fontAlias) || gs.fontAlias : undefined;
      const fontCls = classifyPdfFontName(resolvedBase);

      // Compute perpendicular coordinate (line-stacking axis) & along coordinate
      const axLen = Math.max(1e-6, horizScale);
      const ux = total[0] / axLen;
      const uy = total[1] / axLen;
      const upX = -uy;
      const upY = ux;
      const perpCoord = total[4] * upX + total[5] * upY;
      const alongCoord = total[4] * ux + total[5] * uy;

      const ratioScaleX =
        vertScale > 1e-6 ? Math.round((horizScale / vertScale) * gs.charScaleX) : gs.charScaleX;

      if (
        !firstTextOriginPdf &&
        shownText.trim().length > 0 &&
        Number.isFinite(total[4]) &&
        Number.isFinite(total[5])
      ) {
        firstTextOriginPdf = { x: total[4], y: total[5] };
      }

      textSamples.push({
        weight: cleanWeight,
        fontSizePt: Math.round(effFontSizePt * 100) / 100,
        color: gs.fillColor,
        opacity: gs.fillOpacity,
        fontFamily: fontCls.fontFamily,
        rawFontName: resolvedBase,
        fontWeight: fontCls.fontWeight,
        fontStyle: fontCls.fontStyle,
        ccwDeg,
        charScaleX: Math.max(50, Math.min(200, ratioScaleX)),
        perpCoord,
        alongCoord,
        text: shownText,
      });
    };

    for (const tok of tokens) {
      if (tok.kind !== 'op') {
        operands.push(tok);
        continue;
      }
      const op = tok.value;

      if (op === 'q') {
        stack.push({
          ...gs,
          ctm: [...gs.ctm],
          dashArray: [...gs.dashArray],
        });
      } else if (op === 'Q') {
        const prev = stack.pop();
        if (prev) gs = prev;
      } else if (op === 'cm') {
        const nums = popNums(operands, 6);
        if (nums) {
          gs.ctm = composePdfMatrix(
            [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]],
            gs.ctm
          );
        }
      } else if (op === 'gs' && operands.length >= 1) {
        const nameTok = operands[operands.length - 1];
        if (nameTok.kind === 'name') {
          const entry = extGStateMap.get(nameTok.value);
          if (entry) {
            if (entry.ca !== undefined) gs.fillOpacity = entry.ca;
            if (entry.CA !== undefined) gs.strokeOpacity = entry.CA;
          }
        }
      } else if (op === 'w') {
        const nums = popNums(operands, 1);
        if (nums && nums[0] >= 0) gs.lineWidth = nums[0];
      } else if (op === 'd' && operands.length >= 2) {
        const arrTok = operands[operands.length - 2];
        if (arrTok.kind === 'array') {
          gs.dashArray = arrTok.items
            .filter((it): it is { kind: 'num'; value: number } => it.kind === 'num')
            .map((it) => it.value);
        }
      } else if (op === 'rg') {
        const nums = popNums(operands, 3);
        if (nums) gs.fillColor = rgbArrayToHex(nums);
      } else if (op === 'g') {
        const nums = popNums(operands, 1);
        if (nums) gs.fillColor = rgbArrayToHex(nums);
      } else if (op === 'k') {
        const nums = popNums(operands, 4);
        if (nums) gs.fillColor = rgbArrayToHex(nums);
      } else if (op === 'sc' || op === 'scn') {
        const nums = collectTrailingNums(operands, 4);
        const hex = rgbArrayToHex(nums);
        if (hex) gs.fillColor = hex;
      } else if (op === 'RG') {
        const nums = popNums(operands, 3);
        if (nums) gs.strokeColor = rgbArrayToHex(nums);
      } else if (op === 'G') {
        const nums = popNums(operands, 1);
        if (nums) gs.strokeColor = rgbArrayToHex(nums);
      } else if (op === 'K') {
        const nums = popNums(operands, 4);
        if (nums) gs.strokeColor = rgbArrayToHex(nums);
      } else if (op === 'SC' || op === 'SCN') {
        const nums = collectTrailingNums(operands, 4);
        const hex = rgbArrayToHex(nums);
        if (hex) gs.strokeColor = hex;
      } else if (op === 'BT') {
        inText = true;
        tm = [...IDENTITY_MATRIX];
        tlm = [...IDENTITY_MATRIX];
      } else if (op === 'ET') {
        inText = false;
      } else if (op === 'Tf' && operands.length >= 2) {
        const szTok = operands[operands.length - 1];
        const nameTok = operands[operands.length - 2];
        if (nameTok.kind === 'name' && szTok.kind === 'num') {
          gs.fontAlias = nameTok.value;
          gs.fontSize = szTok.value;
        }
      } else if (op === 'Tz') {
        const nums = popNums(operands, 1);
        if (nums && nums[0] > 0) gs.charScaleX = nums[0];
      } else if (op === 'TL') {
        const nums = popNums(operands, 1);
        if (nums) gs.leading = nums[0];
      } else if (op === 'Tm' && inText) {
        const nums = popNums(operands, 6);
        if (nums) {
          tm = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
          tlm = [...tm];
        }
      } else if ((op === 'Td' || op === 'TD') && inText) {
        const nums = popNums(operands, 2);
        if (nums) {
          if (op === 'TD') gs.leading = -nums[1];
          tlm = composePdfMatrix([1, 0, 0, 1, nums[0], nums[1]], tlm);
          tm = [...tlm];
        }
      } else if (op === 'T*' && inText) {
        tlm = composePdfMatrix([1, 0, 0, 1, 0, -gs.leading], tlm);
        tm = [...tlm];
      } else if ((op === 'Tj' || op === "'" || op === '"') && inText) {
        if (op === "'" || op === '"') {
          tlm = composePdfMatrix([1, 0, 0, 1, 0, -gs.leading], tlm);
          tm = [...tlm];
        }
        const strTok = operands[operands.length - 1];
        if (strTok && strTok.kind === 'str') {
          recordTextShow(strTok.value);
        }
      } else if (op === 'TJ' && inText) {
        const arrTok = operands[operands.length - 1];
        if (arrTok && arrTok.kind === 'array') {
          let chunk = '';
          for (const item of arrTok.items) {
            if (item.kind === 'str') {
              chunk += item.value;
            } else if (item.kind === 'num' && item.value < -180 && chunk.length > 0 && !chunk.endsWith(' ')) {
              // Kerning gap that likely represents a word space
              chunk += ' ';
            }
          }
          if (chunk) recordTextShow(chunk);
        }
      } else if (!inText && (op === 'S' || op === 's' || op === 'B' || op === 'B*' || op === 'b' || op === 'b*')) {
        const ctmScale =
          (Math.hypot(gs.ctm[0], gs.ctm[1]) + Math.hypot(gs.ctm[2], gs.ctm[3])) / 2;
        const effW = Math.round(gs.lineWidth * Math.max(0.01, ctmScale) * 100) / 100;
        const effOp = gs.strokeOpacity ?? 1;
        if (effW > 0 && effOp > 0) {
          paintState.stroke = {
            color: gs.strokeColor ?? paintState.stroke?.color,
            opacity: gs.strokeOpacity ?? paintState.stroke?.opacity,
            width: effW,
            lineStyle:
              gs.dashArray.length > 0
                ? inferLineStyleFromDashArray(gs.dashArray, gs.lineWidth)
                : paintState.stroke?.lineStyle || 'solid',
          };
        }
        if (op === 'B' || op === 'B*' || op === 'b' || op === 'b*') {
          const fOp = gs.fillOpacity ?? 1;
          if (fOp > 0) {
            paintState.fill = {
              color: gs.fillColor ?? paintState.fill?.color,
              opacity: gs.fillOpacity ?? paintState.fill?.opacity,
            };
          }
        }
      } else if (!inText && (op === 'f' || op === 'F' || op === 'f*')) {
        const fOp = gs.fillOpacity ?? 1;
        if (fOp > 0) {
          paintState.fill = {
            color: gs.fillColor ?? paintState.fill?.color,
            opacity: gs.fillOpacity ?? paintState.fill?.opacity,
          };
        }
      } else if (op === 'Do' && operands.length >= 1 && xObjectDict instanceof PDFDict) {
        const nameTok = operands[operands.length - 1];
        if (nameTok.kind === 'name') {
          const xObj = resolve(xObjectDict.get(PDFName.of(nameTok.value)));
          if (xObj instanceof PDFStream) {
            const sub = resolve(xObj.dict.get(PDFName.of('Subtype')));
            if (sub instanceof PDFName && decodePdfNameHex(sub.decodeText()) === 'Form') {
              const subMatNums = readNumArrayFromDict(xObj.dict.get(PDFName.of('Matrix')), resolve);
              const subMat: PdfMatrix =
                subMatNums.length >= 6
                  ? [
                      subMatNums[0],
                      subMatNums[1],
                      subMatNums[2],
                      subMatNums[3],
                      subMatNums[4],
                      subMatNums[5],
                    ]
                  : [...IDENTITY_MATRIX];
              interpretFormStream(xObj, composePdfMatrix(subMat, gs.ctm), depth + 1);
            }
          }
        }
      }

      operands.length = 0;
    }
  };

  interpretFormStream(nObj, rootCtm, 0);

  // Aggregate weighted dominant text attributes from appearance samples
  const pickWeighted = <T,>(getter: (s: TextSample) => T | undefined): T | undefined => {
    const counts = new Map<T, number>();
    for (const s of textSamples) {
      const val = getter(s);
      if (val === undefined) continue;
      counts.set(val, (counts.get(val) || 0) + s.weight);
    }
    let best: T | undefined;
    let bestWeight = 0;
    counts.forEach((w, val) => {
      if (w > bestWeight) {
        bestWeight = w;
        best = val;
      }
    });
    return best;
  };

  const dominantTextFontSizePt = pickWeighted((s) =>
    s.fontSizePt >= 1 && s.fontSizePt <= 500 ? Math.round(s.fontSizePt * 10) / 10 : undefined
  );
  const dominantTextColor = pickWeighted((s) => s.color || undefined);
  const dominantTextOpacity = pickWeighted((s) => (s.opacity !== null ? s.opacity : undefined));
  const dominantFontFamily = pickWeighted((s) => s.fontFamily);
  const dominantRawFontName = pickWeighted((s) => s.rawFontName);
  const dominantFontWeight = pickWeighted((s) => s.fontWeight);
  const dominantFontStyle = pickWeighted((s) => s.fontStyle);
  const dominantTextCcwDeg = pickWeighted((s) => s.ccwDeg);
  const dominantCharScaleX = pickWeighted((s) =>
    Math.abs(s.charScaleX - 100) >= 3 ? s.charScaleX : undefined
  );

  // Group text samples into distinct visual lines (ordered top-to-bottom along -perpCoord)
  const lineBuckets: Array<{ perp: number; items: Array<{ along: number; text: string }> }> = [];
  const lineTol = Math.max(1.5, (dominantTextFontSizePt || 12) * 0.35);
  for (const s of textSamples) {
    let bucket = lineBuckets.find((b) => Math.abs(b.perp - s.perpCoord) <= lineTol);
    if (!bucket) {
      bucket = { perp: s.perpCoord, items: [] };
      lineBuckets.push(bucket);
    }
    bucket.items.push({ along: s.alongCoord, text: s.text });
  }
  // Higher perpCoord is visually higher (since up = +perp in PDF user space)
  lineBuckets.sort((a, b) => b.perp - a.perp);

  const extractedTextLines = lineBuckets
    .map((b) =>
      b.items
        .sort((a, c) => a.along - c.along)
        .map((it) => it.text)
        .join('')
        .trimEnd()
    )
    .filter((l) => l.length > 0);

  let estimatedLineHeight: number | undefined;
  if (lineBuckets.length >= 2 && dominantTextFontSizePt && dominantTextFontSizePt >= 4) {
    const diffs: number[] = [];
    for (let i = 1; i < lineBuckets.length; i++) {
      const d = Math.abs(lineBuckets[i - 1].perp - lineBuckets[i].perp);
      if (d > dominantTextFontSizePt * 0.7 && d < dominantTextFontSizePt * 2.6) {
        diffs.push(d);
      }
    }
    if (diffs.length > 0) {
      diffs.sort((a, b) => a - b);
      const med = diffs[Math.floor(diffs.length / 2)];
      const ratio = med / dominantTextFontSizePt;
      if (ratio >= 0.85 && ratio <= 2.4) {
        estimatedLineHeight = Math.round(ratio * 100) / 100;
      }
    }
  }

  // Silence unused parameter lint while keeping pdfDoc available for future font/stream lookups
  void pdfDoc;

  return {
    hasAppearance: true,
    bboxToRectScaleX,
    bboxToRectScaleY,
    apMatrixCcwDeg,
    hasTextOps: textSamples.length > 0,
    dominantTextFontSizePt,
    dominantTextColor,
    dominantTextOpacity,
    dominantFontFamily,
    dominantRawFontName,
    dominantFontWeight,
    dominantFontStyle,
    dominantTextCcwDeg,
    dominantCharScaleX,
    firstTextOriginPdf,
    visualLineCount: lineBuckets.length,
    estimatedLineHeight,
    extractedTextLines,
    hasVisibleStroke: Boolean(paintState.stroke),
    strokeColor: paintState.stroke?.color,
    strokeOpacity: paintState.stroke?.opacity,
    strokeWidth: paintState.stroke?.width,
    strokeLineStyle: paintState.stroke?.lineStyle,
    hasVisibleFill: Boolean(paintState.fill),
    fillColor: paintState.fill?.color,
    fillOpacity: paintState.fill?.opacity,
  };
}

const PDF_BLEND_MODE_MAP: Record<string, PdfBlendMode> = {
  Normal: 'Normal',
  Compatible: 'Normal',
  Multiply: 'Multiply',
  Screen: 'Screen',
  Overlay: 'Overlay',
  Darken: 'Darken',
  Lighten: 'Lighten',
  ColorDodge: 'ColorDodge',
  ColorBurn: 'ColorBurn',
  HardLight: 'HardLight',
  SoftLight: 'SoftLight',
  Difference: 'Difference',
  Exclusion: 'Exclusion',
};

export function mapPdfBlendModeName(raw: string | undefined | null): PdfBlendMode | undefined {
  if (!raw) return undefined;
  const clean = raw.replace(/^\//, '').trim();
  return PDF_BLEND_MODE_MAP[clean];
}

function collectUnsupportedBlendModeNamesFromPdfValue(
  val: unknown,
  resolve: (v: unknown) => unknown,
  out: Set<string>
): void {
  const resolved = resolve(val);
  if (resolved instanceof PDFName) {
    const rawName = decodePdfNameHex(resolved.decodeText()).replace(/^\//, '').trim();
    if (rawName && !mapPdfBlendModeName(rawName)) {
      out.add(rawName);
    }
    return;
  }
  if (resolved instanceof PDFArray) {
    let anySupported = false;
    const unsupported: string[] = [];
    for (let i = 0; i < resolved.size(); i++) {
      const item = resolve(resolved.get(i));
      if (item instanceof PDFName) {
        const rawName = decodePdfNameHex(item.decodeText()).replace(/^\//, '').trim();
        if (!rawName) continue;
        if (mapPdfBlendModeName(rawName)) {
          anySupported = true;
        } else {
          unsupported.push(rawName);
        }
      }
    }
    if (!anySupported) {
      for (const name of unsupported) out.add(name);
    }
  }
}

/**
 * Inspects an annotation dictionary's `/BM` entry and its root `/AP /N` `/Resources /ExtGState`
 * `/BM` entries for any blend mode names not supported by `PdfBlendMode`.
 */
export function findUnsupportedPdfBlendModeNames(
  annotDict: PDFDict,
  resolve: (v: unknown) => unknown
): string[] {
  const unsupported = new Set<string>();
  collectUnsupportedBlendModeNamesFromPdfValue(
    annotDict.get(PDFName.of('BM')),
    resolve,
    unsupported
  );

  const apDict = resolve(annotDict.get(PDFName.of('AP')));
  if (apDict instanceof PDFDict) {
    let nObj = resolve(apDict.get(PDFName.of('N')));
    if (nObj instanceof PDFDict && !(nObj instanceof PDFStream)) {
      const asVal = resolve(annotDict.get(PDFName.of('AS')));
      const asKey = asVal instanceof PDFName ? asVal : undefined;
      let resolvedState: unknown = asKey ? resolve(nObj.get(asKey)) : undefined;
      if (!(resolvedState instanceof PDFStream)) {
        for (const [, v] of nObj.entries()) {
          const candidate = resolve(v);
          if (candidate instanceof PDFStream) {
            resolvedState = candidate;
            break;
          }
        }
      }
      nObj = resolvedState;
    }
    if (nObj instanceof PDFStream) {
      const rootRes = resolve(nObj.dict.get(PDFName.of('Resources')));
      if (rootRes instanceof PDFDict) {
        const gsDict = resolve(rootRes.get(PDFName.of('ExtGState')));
        if (gsDict instanceof PDFDict) {
          for (const [, vRef] of gsDict.entries()) {
            const gsObj = resolve(vRef);
            if (!(gsObj instanceof PDFDict)) continue;
            collectUnsupportedBlendModeNamesFromPdfValue(
              gsObj.get(PDFName.of('BM')),
              resolve,
              unsupported
            );
          }
        }
      }
    }
  }

  return Array.from(unsupported);
}

function readBlendModeFromPdfValue(
  val: unknown,
  resolve: (v: unknown) => unknown
): PdfBlendMode | undefined {
  const resolved = resolve(val);
  if (resolved instanceof PDFName) {
    return mapPdfBlendModeName(decodePdfNameHex(resolved.decodeText()));
  }
  if (resolved instanceof PDFArray) {
    for (let i = 0; i < resolved.size(); i++) {
      const item = resolve(resolved.get(i));
      if (item instanceof PDFName) {
        const mapped = mapPdfBlendModeName(decodePdfNameHex(item.decodeText()));
        if (mapped) return mapped;
      }
    }
  }
  return undefined;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + CHUNK));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export interface ExtractedStampAppearance {
  appearancePdfBase64: string;
  appearanceBBox: [number, number, number, number];
  imageDataUrl?: string;
  effectiveOpacity: number;
  effectiveBlendMode?: PdfBlendMode;
}

export type ExtractStampAppearanceResult =
  | { ok: true; appearance: ExtractedStampAppearance }
  | { ok: false; reason: string };

const DIRECT_PAINT_OPS = new Set([
  'S',
  's',
  'f',
  'F',
  'f*',
  'B',
  'B*',
  'b',
  'b*',
  'Tj',
  'TJ',
  "'",
  '"',
  'sh',
  'BI',
]);

/**
 * Losslessly extracts a `/Stamp` annotation's `/AP /N` Form XObject (resolving `/AS` if `/N`
 * is a state sub-dictionary), detects effective `/BM` blend mode and root `/ExtGState` `/ca`
 * opacity, packages `/AP /N` into a normalized 1-page micro-PDF without re-encoding images or
 * vector streams, and renders an alpha-enabled PNG preview via PDF.js.
 */
export async function extractStampAppearance(
  annotDict: PDFDict,
  rectNums: number[],
  srcDoc: PDFDocument,
  resolve: (v: unknown) => unknown
): Promise<ExtractStampAppearanceResult> {
  try {
    const apDict = resolve(annotDict.get(PDFName.of('AP')));
    if (!(apDict instanceof PDFDict)) {
      return { ok: false, reason: 'Missing /AP dictionary' };
    }

    let nObj = resolve(apDict.get(PDFName.of('N')));
    if (nObj instanceof PDFDict && !(nObj instanceof PDFStream)) {
      const asVal = resolve(annotDict.get(PDFName.of('AS')));
      const asKey = asVal instanceof PDFName ? asVal : undefined;
      let resolvedState: unknown;
      if (asKey) {
        resolvedState = resolve(nObj.get(asKey));
      }
      if (!(resolvedState instanceof PDFStream)) {
        for (const [, v] of nObj.entries()) {
          const candidate = resolve(v);
          if (candidate instanceof PDFStream) {
            resolvedState = candidate;
            break;
          }
        }
      }
      nObj = resolvedState;
    }

    if (!(nObj instanceof PDFStream)) {
      return { ok: false, reason: 'Missing /AP /N appearance stream' };
    }

    const rawBytes = nObj instanceof PDFRawStream ? nObj.contents : nObj.getContents();
    if (!rawBytes || rawBytes.length === 0) {
      return { ok: false, reason: 'Empty /AP /N appearance stream' };
    }

    const contentText = decodeStreamToLatin1(nObj);
    if (contentText !== null && contentText.trim().length === 0) {
      return { ok: false, reason: 'Empty /AP /N appearance stream' };
    }

    const streamDict = nObj.dict;

    // 1. Inspect annotation /CA and /BM
    const annotCaObj = resolve(annotDict.get(PDFName.of('CA')));
    const annotCa =
      annotCaObj instanceof PDFNumber && Number.isFinite(annotCaObj.asNumber())
        ? clamp01(annotCaObj.asNumber())
        : undefined;
    const annotBm = readBlendModeFromPdfValue(annotDict.get(PDFName.of('BM')), resolve);

    // 2. Inspect root /Resources /ExtGState in /AP /N
    const rootGsMap = new Map<
      string,
      { ca?: number; CA?: number; bm?: PdfBlendMode }
    >();
    const rootRes = resolve(streamDict.get(PDFName.of('Resources')));
    if (rootRes instanceof PDFDict) {
      const gsDict = resolve(rootRes.get(PDFName.of('ExtGState')));
      if (gsDict instanceof PDFDict) {
        for (const [kObj, vRef] of gsDict.entries()) {
          const gsObj = resolve(vRef);
          if (!(gsObj instanceof PDFDict)) continue;
          const caObj = resolve(gsObj.get(PDFName.of('ca')));
          const CAObj = resolve(gsObj.get(PDFName.of('CA')));
          const bm = readBlendModeFromPdfValue(gsObj.get(PDFName.of('BM')), resolve);
          rootGsMap.set(decodePdfNameHex(kObj.decodeText()), {
            ca:
              caObj instanceof PDFNumber && Number.isFinite(caObj.asNumber())
                ? clamp01(caObj.asNumber())
                : undefined,
            CA:
              CAObj instanceof PDFNumber && Number.isFinite(CAObj.asNumber())
                ? clamp01(CAObj.asNumber())
                : undefined,
            bm,
          });
        }
      }
    }

    // 3. Walk root /AP /N tokens to detect /BM and /ca applied around Do invocations
    let detectedApBm: PdfBlendMode | undefined;
    let hasDirectPaintOps = false;
    const doSamples: Array<{ ca?: number; bm?: PdfBlendMode; gsNames: string[] }> = [];

    if (contentText && rootGsMap.size > 0) {
      const tokens = tokenizePdfContentStream(contentText);
      const operands: StreamToken[] = [];
      interface RootGsFrame {
        ca?: number;
        bm?: PdfBlendMode;
        gsNames: string[];
      }
      const stack: RootGsFrame[] = [];
      let cur: RootGsFrame = { gsNames: [] };

      for (const tok of tokens) {
        if (tok.kind !== 'op') {
          operands.push(tok);
          continue;
        }
        const op = tok.value;
        if (op === 'q') {
          stack.push({ ca: cur.ca, bm: cur.bm, gsNames: [...cur.gsNames] });
        } else if (op === 'Q') {
          const prev = stack.pop();
          if (prev) cur = prev;
        } else if (op === 'gs' && operands.length >= 1) {
          const nameTok = operands[operands.length - 1];
          if (nameTok.kind === 'name') {
            const entry = rootGsMap.get(nameTok.value);
            if (entry) {
              if (entry.ca !== undefined) cur.ca = entry.ca;
              if (entry.bm !== undefined) cur.bm = entry.bm;
              if (!cur.gsNames.includes(nameTok.value)) {
                cur.gsNames.push(nameTok.value);
              }
            }
          }
        } else if (op === 'Do') {
          doSamples.push({ ca: cur.ca, bm: cur.bm, gsNames: [...cur.gsNames] });
          if (cur.bm && cur.bm !== 'Normal' && !detectedApBm) {
            detectedApBm = cur.bm;
          }
        } else if (DIRECT_PAINT_OPS.has(op)) {
          hasDirectPaintOps = true;
          if (cur.bm && cur.bm !== 'Normal' && !detectedApBm) {
            detectedApBm = cur.bm;
          }
        }
        operands.length = 0;
      }
    } else if (!contentText && rootGsMap.size > 0) {
      // Fallback if content stream couldn't be decoded: check root ExtGState entries for non-Normal BM
      for (const entry of rootGsMap.values()) {
        if (entry.bm && entry.bm !== 'Normal') {
          detectedApBm = entry.bm;
          break;
        }
      }
    }

    // Determine if all root painting is uniform Do invocation(s) sharing the same root ExtGState /ca
    let uniformDoCa: number | undefined;
    let uniformDoGsNamesToNeutralize: Set<string> | null = null;
    if (!hasDirectPaintOps && doSamples.length > 0) {
      const firstCa = doSamples[0].ca;
      const allSameCa =
        firstCa !== undefined &&
        doSamples.every((s) => s.ca !== undefined && Math.abs(s.ca - firstCa) < 1e-3);
      if (allSameCa) {
        uniformDoCa = firstCa;
        uniformDoGsNamesToNeutralize = new Set<string>();
        for (const sample of doSamples) {
          for (const gsName of sample.gsNames) {
            uniformDoGsNamesToNeutralize.add(gsName);
          }
        }
      }
    }

    // Combine effective opacity without double-multiplying when annot /CA mirrors root /ExtGState /ca
    let effectiveOpacity = 1;
    let hoistedDoCa = false;
    if (uniformDoCa !== undefined && uniformDoCa < 0.999) {
      hoistedDoCa = true;
      if (
        annotCa === undefined ||
        Math.abs(annotCa - 1) < 1e-3 ||
        Math.abs(annotCa - uniformDoCa) < 0.02
      ) {
        effectiveOpacity = uniformDoCa;
      } else {
        effectiveOpacity = clamp01(annotCa * uniformDoCa);
      }
    } else if (annotCa !== undefined) {
      effectiveOpacity = annotCa;
    }
    effectiveOpacity = Math.max(0.05, Math.min(1, effectiveOpacity));

    const effectiveBlendMode: PdfBlendMode | undefined =
      annotBm && annotBm !== 'Normal'
        ? annotBm
        : detectedApBm && detectedApBm !== 'Normal'
          ? detectedApBm
          : annotBm || detectedApBm;

    const shouldNeutralizeHoistedBm =
      Boolean(
        effectiveBlendMode &&
          effectiveBlendMode !== 'Normal' &&
          !hasDirectPaintOps &&
          doSamples.length > 0 &&
          doSamples.every((s) => s.bm === effectiveBlendMode)
      );

    // 4. Compute normalized /BBox and /Matrix in [0, 0, tbW, tbH]
    const rectW = rectNums.length >= 4 ? Math.abs(rectNums[2] - rectNums[0]) : 0;
    const rectH = rectNums.length >= 4 ? Math.abs(rectNums[3] - rectNums[1]) : 0;
    const rawBBox = readNumArrayFromDict(streamDict.get(PDFName.of('BBox')), resolve);
    const hasValidBBox =
      rawBBox.length >= 4 &&
      rawBBox.every((n) => Number.isFinite(n)) &&
      Math.abs(rawBBox[2] - rawBBox[0]) > 1e-4 &&
      Math.abs(rawBBox[3] - rawBBox[1]) > 1e-4;
    const bbox: [number, number, number, number] = hasValidBBox
      ? [rawBBox[0], rawBBox[1], rawBBox[2], rawBBox[3]]
      : [0, 0, rectW, rectH];

    const rawMat = readNumArrayFromDict(streamDict.get(PDFName.of('Matrix')), resolve);
    const apMatrix: PdfMatrix =
      rawMat.length >= 6 && rawMat.every((n) => Number.isFinite(n))
        ? [rawMat[0], rawMat[1], rawMat[2], rawMat[3], rawMat[4], rawMat[5]]
        : [...IDENTITY_MATRIX];

    const corners = [
      applyPdfMatrix(apMatrix, bbox[0], bbox[1]),
      applyPdfMatrix(apMatrix, bbox[2], bbox[1]),
      applyPdfMatrix(apMatrix, bbox[2], bbox[3]),
      applyPdfMatrix(apMatrix, bbox[0], bbox[3]),
    ];
    const txMin = Math.min(...corners.map((p) => p.x));
    const txMax = Math.max(...corners.map((p) => p.x));
    const tyMin = Math.min(...corners.map((p) => p.y));
    const tyMax = Math.max(...corners.map((p) => p.y));
    const tbW = txMax - txMin;
    const tbH = tyMax - tyMin;

    if (!Number.isFinite(tbW) || !Number.isFinite(tbH) || tbW <= 1e-4 || tbH <= 1e-4) {
      return { ok: false, reason: 'Invalid or zero-size /AP /N /BBox' };
    }

    // 5. Losslessly package /AP /N into a 1-page micro-PDF
    const apDoc = await PDFDocument.create({ updateMetadata: false });
    const apPage = apDoc.addPage([tbW, tbH]);

    const copier = PDFObjectCopier.for(srcDoc.context, apDoc.context);
    const copiedForm = copier.copy(nObj);

    // Ensure required Form XObject entries exist and normalize /Matrix origin to [0, 0, tbW, tbH]
    copiedForm.dict.set(PDFName.of('Type'), PDFName.of('XObject'));
    copiedForm.dict.set(PDFName.of('Subtype'), PDFName.of('Form'));
    if (!hasValidBBox) {
      copiedForm.dict.set(PDFName.of('BBox'), apDoc.context.obj(bbox));
    }
    const normalizedMatrix: PdfMatrix = [
      apMatrix[0],
      apMatrix[1],
      apMatrix[2],
      apMatrix[3],
      apMatrix[4] - txMin,
      apMatrix[5] - tyMin,
    ];
    copiedForm.dict.set(PDFName.of('Matrix'), apDoc.context.obj(normalizedMatrix));

    // Neutralize hoisted root ExtGState /ca (and matching /CA or uniform /BM) on a cloned dict
    // so live canvas preview & PDF re-export never double-apply opacity or lock blendMode.
    const gsNamesToNeutralize = new Set<string>();
    if (hoistedDoCa && uniformDoGsNamesToNeutralize) {
      uniformDoGsNamesToNeutralize.forEach((n) => gsNamesToNeutralize.add(n));
    }
    if (shouldNeutralizeHoistedBm) {
      for (const sample of doSamples) {
        sample.gsNames.forEach((n) => gsNamesToNeutralize.add(n));
      }
    }
    if (gsNamesToNeutralize.size > 0) {
      const copiedResRaw = copiedForm.dict.get(PDFName.of('Resources'));
      const copiedRes =
        copiedResRaw instanceof PDFRef ? apDoc.context.lookup(copiedResRaw) : copiedResRaw;
      if (copiedRes instanceof PDFDict) {
        const copiedGsRaw = copiedRes.get(PDFName.of('ExtGState'));
        const copiedGsDict =
          copiedGsRaw instanceof PDFRef ? apDoc.context.lookup(copiedGsRaw) : copiedGsRaw;
        if (copiedGsDict instanceof PDFDict) {
          const nextRes = copiedRes.clone(apDoc.context);
          const nextGsDict = copiedGsDict.clone(apDoc.context);
          for (const [kObj, vVal] of copiedGsDict.entries()) {
            const decodedKey = decodePdfNameHex(kObj.decodeText());
            if (!gsNamesToNeutralize.has(decodedKey)) continue;
            const entryObj = vVal instanceof PDFRef ? apDoc.context.lookup(vVal) : vVal;
            if (!(entryObj instanceof PDFDict)) continue;
            const clonedEntry = entryObj.clone(apDoc.context);
            if (hoistedDoCa && uniformDoCa !== undefined) {
              clonedEntry.set(PDFName.of('ca'), PDFNumber.of(1));
              const existingCA = clonedEntry.get(PDFName.of('CA'));
              const resolvedCA =
                existingCA instanceof PDFRef ? apDoc.context.lookup(existingCA) : existingCA;
              if (
                resolvedCA instanceof PDFNumber &&
                Math.abs(resolvedCA.asNumber() - uniformDoCa) < 0.02
              ) {
                clonedEntry.set(PDFName.of('CA'), PDFNumber.of(1));
              }
            }
            if (shouldNeutralizeHoistedBm) {
              clonedEntry.set(PDFName.of('BM'), PDFName.of('Normal'));
            }
            nextGsDict.set(kObj, apDoc.context.register(clonedEntry));
          }
          nextRes.set(PDFName.of('ExtGState'), nextGsDict);
          copiedForm.dict.set(PDFName.of('Resources'), nextRes);
        }
      }
    }

    const copiedFormRef = apDoc.context.register(copiedForm);
    const xObjKey = apPage.node.newXObject('StampAp', copiedFormRef);
    apPage.pushOperators(pushGraphicsState(), drawObject(xObjKey), popGraphicsState());

    const microPdfBytes = await apDoc.save({
      useObjectStreams: false,
      updateFieldAppearances: false,
    });
    const appearancePdfBase64 = uint8ArrayToBase64(microPdfBytes);

    // 6. Render alpha-enabled PNG preview via PDF.js for interactive DOM & thumbnails
    let imageDataUrl: string | undefined;
    if (typeof document !== 'undefined') {
      await ensurePdfJsWorkerConfigured();
      const loadingTask = createPdfJsLoadingTask(microPdfBytes, undefined, { skipSlice: false });
      let pdfJsDoc: Awaited<typeof loadingTask.promise> | null = null;
      try {
        pdfJsDoc = await loadingTask.promise;
        const pdfPage = await pdfJsDoc.getPage(1);
        try {
          const maxDimPt = Math.max(1, tbW, tbH);
          const desiredScale = maxDimPt < 180 ? 3 : 2.5;
          const renderScale = Math.max(0.1, Math.min(desiredScale, 2048 / maxDimPt));
          const viewport = pdfPage.getViewport({ scale: renderScale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.min(2048, Math.round(viewport.width)));
          canvas.height = Math.max(1, Math.min(2048, Math.round(viewport.height)));
          const ctx = canvas.getContext('2d', { alpha: true });
          if (!ctx) {
            return { ok: false, reason: 'Could not create 2D canvas context for /AP /N preview' };
          }
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          await pdfPage.render({
            canvas,
            canvasContext: ctx,
            viewport,
            background: 'rgba(0,0,0,0)',
          }).promise;
          imageDataUrl = canvas.toDataURL('image/png');
        } finally {
          try {
            pdfPage.cleanup();
          } catch {
            // ignore cleanup errors
          }
        }
      } catch (renderErr) {
        const msg = renderErr instanceof Error ? renderErr.message : String(renderErr);
        return { ok: false, reason: `PDF.js /AP /N preview render failed (${msg})` };
      } finally {
        try {
          if (pdfJsDoc) await pdfJsDoc.cleanup();
        } catch {
          // ignore cleanup errors
        }
        try {
          await loadingTask.destroy();
        } catch {
          // ignore destroy errors
        }
      }
    }

    return {
      ok: true,
      appearance: {
        appearancePdfBase64,
        appearanceBBox: [0, 0, tbW, tbH],
        ...(imageDataUrl ? { imageDataUrl } : {}),
        effectiveOpacity,
        ...(effectiveBlendMode && effectiveBlendMode !== 'Normal'
          ? { effectiveBlendMode }
          : {}),
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `/AP /N extraction error (${msg})` };
  }
}
