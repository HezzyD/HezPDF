import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  decodePDFRawStream,
} from 'pdf-lib';
import {
  AnnotationStyle,
  FormBorderStyle,
  FormCheckMarkStyle,
  FormChoiceOption,
  FormFieldConfig,
  FormRawAaScripts,
  PageTabOrderMode,
  PdfAnnotation,
  RichTextRun,
  TextAlignment,
} from '../types/pdf';
import {
  clamp01,
  decodePdfNameHex,
  decodePdfTextNormalized,
  decodePdfTextRaw,
  extractFontResourceMap,
  extractStampAppearance,
  findUnsupportedPdfBlendModeNames,
  mapPdfLineEndingToCap,
  normalizeOrthoDeg,
  parseAppearanceStream,
  parseBorderStyle,
  parseCssStyleDeclarations,
  parseDefaultAppearance,
  parsePdfColorArray,
  parseRichContent,
} from './pdfAnnotationParser';
import { inspectManagedPdfPushbutton, rotateAnnotationsForPages } from './pdfOperations';
import {
  isStandardAcrobatScript,
  parseAcrobatCalculateScript,
  parseAcrobatFormatScript,
  parseAcrobatValidateScript,
} from './formFieldFormatters';
import { normalizeRuns, runsToPlainText } from './richText';
import { isFormFieldType, STANDARD_PDF_FONT_HELVETICA } from './styleCapabilities';
import { resolveProprietarySymbolGlyph } from './stampSymbols';
import { fitImportedTypewriterBox } from './typewriterLayout';

function stampColorForLabel(label: string): string {
  const lower = label.toLowerCase();
  if (lower.includes('approv') || lower.includes('accept')) return '#16A34A';
  if (lower.includes('review') || lower.includes('final')) return '#2563EB';
  if (
    lower.includes('conf') ||
    lower.includes('secret') ||
    lower.includes('reject') ||
    lower.includes('void')
  ) {
    return '#DC2626';
  }
  if (lower.includes('draft')) return '#D97706';
  return '#DC2626';
}

function applyRectDifferences(rectNums: number[], rdNums: number[]): number[] {
  if (rectNums.length < 4 || rdNums.length < 4) return rectNums;
  const minX = Math.min(rectNums[0], rectNums[2]);
  const maxX = Math.max(rectNums[0], rectNums[2]);
  const minY = Math.min(rectNums[1], rectNums[3]);
  const maxY = Math.max(rectNums[1], rectNums[3]);
  const left = Math.max(0, rdNums[0]);
  const bottom = Math.max(0, rdNums[1]);
  const right = Math.max(0, rdNums[2]);
  const top = Math.max(0, rdNums[3]);
  const innerMinX = minX + left;
  const innerMinY = minY + bottom;
  const innerMaxX = maxX - right;
  const innerMaxY = maxY - top;
  if (innerMaxX - innerMinX > 2 && innerMaxY - innerMinY > 2) {
    return [innerMinX, innerMinY, innerMaxX, innerMaxY];
  }
  return rectNums;
}

function normalizeTextForComparison(text: string): string {
  return text.replace(/\s+/g, '');
}

function scaleRichRunsFontSize(
  runs: RichTextRun[],
  scaleFactor: number
): RichTextRun[] {
  if (!Number.isFinite(scaleFactor) || Math.abs(scaleFactor - 1) <= 0.05) {
    return runs;
  }
  return runs.map((run) => {
    if (!run.style?.fontSize) return run;
    const scaled = Math.max(
      4,
      Math.min(300, Math.round(run.style.fontSize * scaleFactor * 10) / 10)
    );
    return {
      ...run,
      style: {
        ...run.style,
        fontSize: scaled,
      },
    };
  });
}

function hasAnyRunStyleOverride(runs: RichTextRun[]): boolean {
  return runs.some((r) => Boolean(r.style && Object.keys(r.style).length > 0));
}

type IngestWarning = {
  page: number;
  subtype: string;
  category: 'preserved-native' | 'fallback' | 'dropped-property';
  detail: string;
};

const INGESTABLE_SUBTYPES = new Set([
  'FreeText',
  'Text',
  'Square',
  'Circle',
  'Polygon',
  'Line',
  'Highlight',
  'Underline',
  'StrikeOut',
  'Squiggly',
  'Ink',
  'PolyLine',
  'Stamp',
  'Widget',
]);

function isNonOrthogonalAngle(deg: number | undefined): boolean {
  if (deg === undefined || !Number.isFinite(deg)) return false;
  const mod = ((deg % 90) + 90) % 90;
  return mod > 0.5 && 90 - mod > 0.5;
}

function emitIngestWarningsSummary(warnings: IngestWarning[]): void {
  if (warnings.length === 0) return;

  const grouped = new Map<
    string,
    {
      subtype: string;
      category: IngestWarning['category'];
      detail: string;
      count: number;
      pages: Set<number>;
    }
  >();

  for (const w of warnings) {
    const key = `${w.subtype}\u0000${w.category}\u0000${w.detail}`;
    let entry = grouped.get(key);
    if (!entry) {
      entry = {
        subtype: w.subtype,
        category: w.category,
        detail: w.detail,
        count: 0,
        pages: new Set<number>(),
      };
      grouped.set(key, entry);
    }
    entry.count += 1;
    entry.pages.add(w.page);
  }

  const formatPages = (pageSet: Set<number>): string => {
    const sorted = Array.from(pageSet).sort((a, b) => a - b);
    if (sorted.length <= 5) return sorted.join(', ');
    return `${sorted.slice(0, 5).join(', ')} (+${sorted.length - 5} more)`;
  };

  const allRows = Array.from(grouped.values()).map((g) => ({
    subtype: g.subtype,
    category: g.category,
    count: g.count,
    pages: formatPages(g.pages),
    detail: g.detail,
  }));

  let summaryRows = allRows;
  if (allRows.length > 25) {
    const sortedByCount = [...allRows].sort((a, b) => b.count - a.count);
    const kept = sortedByCount.slice(0, 25);
    const omitted = sortedByCount.slice(25);
    const omittedTotal = omitted.reduce((sum, r) => sum + r.count, 0);
    summaryRows = [
      ...kept,
      {
        subtype: '(other)',
        category: 'preserved-native',
        count: omittedTotal,
        pages: 'various',
        detail: `${omitted.length} additional warning group(s) summarized`,
      },
    ];
  }

  console.warn(
    `[HezPDF][Ingest] ${warnings.length} unhandled/degraded annotation detail(s) detected (expand for table):`
  );
  console.groupCollapsed(`[HezPDF][Ingest] Details (${warnings.length})`);
  console.table(summaryRows);
  console.groupEnd();
}

export interface PdfIngestionResult {
  cleanedBytes: Uint8Array;
  ingestedAnnotations: PdfAnnotation[];
  hasXfaForm?: boolean;
  pageTabOrders?: Record<number, PageTabOrderMode>;
  calculationOrder?: string[];
  hasCustomFormJs?: boolean;
}

/**
 * Inspects every page's `/Annots` dictionary in a PDF file and converts standard
 * PDF annotation subtypes (FreeText, Text, Square, Circle, Line/Arrow/Dimension,
 * Highlight, Underline/StrikeOut/Squiggly, Ink, Stamp, Polygon/PolyLine, Widget
 * fields/signatures) into interactive, editable PdfAnnotation objects, stripping
 * ingested entries from the working PDF so they neither duplicate nor stick as
 * static graphics on export.
 */
export async function ingestPdfAnnotations(pdfBytes: Uint8Array): Promise<PdfIngestionResult> {
  try {
    const pdfDoc = await PDFDocument.load(pdfBytes, {
      ignoreEncryption: false,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
    const pages = pdfDoc.getPages();
    const ingested: PdfAnnotation[] = [];
    const warnings: IngestWarning[] = [];
    let modifiedPdf = false;
    const baseTime = Date.now();
    let seq = 0;

    const resolve = (val: unknown): unknown => {
      let curr = val;
      let guard = 0;
      while (curr instanceof PDFRef && guard < 8) {
        curr = pdfDoc.context.lookup(curr);
        guard++;
      }
      return curr;
    };

    const getInheritable = (dict: PDFDict, key: string): unknown => {
      let curr: PDFDict | undefined = dict;
      const visited = new Set<PDFDict>();
      let depth = 0;
      while (curr && !visited.has(curr) && depth < 16) {
        visited.add(curr);
        const direct = resolve(curr.get(PDFName.of(key)));
        if (direct !== undefined) return direct;
        const parent = resolve(curr.get(PDFName.of('Parent')));
        curr = parent instanceof PDFDict ? parent : undefined;
        depth++;
      }
      return undefined;
    };

    const STRUCTURAL_FF_MASK = (1 << 16) | (1 << 15) | (1 << 17);
    const getResolvedFieldFlags = (dict: PDFDict): number => {
      let baseFlags: number | undefined;
      let structuralBits = 0;
      let curr: PDFDict | undefined = dict;
      const visited = new Set<PDFDict>();
      let depth = 0;
      while (curr && !visited.has(curr) && depth < 16) {
        visited.add(curr);
        const directFf = resolve(curr.get(PDFName.of('Ff')));
        const numFf = directFf instanceof PDFNumber ? directFf.asNumber() : undefined;
        if (numFf !== undefined) {
          if (baseFlags === undefined) {
            baseFlags = numFf;
          }
          structuralBits |= numFf & STRUCTURAL_FF_MASK;
        }
        const parent = resolve(curr.get(PDFName.of('Parent')));
        curr = parent instanceof PDFDict ? parent : undefined;
        depth++;
      }
      return (baseFlags ?? 0) | structuralBits;
    };

    const actionObjHasJavaScript = (actionVal: unknown, depth = 0): boolean => {
      if (depth > 6) return false;
      const resolvedAction = resolve(actionVal);
      if (resolvedAction instanceof PDFArray) {
        for (let i = 0; i < resolvedAction.size(); i++) {
          if (actionObjHasJavaScript(resolvedAction.get(i), depth + 1)) return true;
        }
        return false;
      }
      if (!(resolvedAction instanceof PDFDict)) return false;
      const actionType = readNameStr(resolvedAction.get(PDFName.of('S')));
      if (actionType === 'JavaScript' || resolvedAction.get(PDFName.of('JS')) !== undefined) {
        return true;
      }
      const nextVal = resolvedAction.get(PDFName.of('Next'));
      if (nextVal !== undefined && actionObjHasJavaScript(nextVal, depth + 1)) {
        return true;
      }
      return false;
    };

    const widgetHasJavaScriptAction = (widgetDict: PDFDict): boolean => {
      let curr: PDFDict | undefined = widgetDict;
      const visited = new Set<PDFDict>();
      let depth = 0;
      while (curr && !visited.has(curr) && depth < 16) {
        visited.add(curr);
        const mainAction = curr.get(PDFName.of('A'));
        if (mainAction !== undefined && actionObjHasJavaScript(mainAction)) {
          return true;
        }
        const aaObj = resolve(curr.get(PDFName.of('AA')));
        if (aaObj instanceof PDFDict) {
          for (const [, val] of aaObj.entries()) {
            if (actionObjHasJavaScript(val)) {
              return true;
            }
          }
        }
        const parent = resolve(curr.get(PDFName.of('Parent')));
        curr = parent instanceof PDFDict ? parent : undefined;
        depth++;
      }
      return false;
    };

    const getFullQualifiedFieldName = (dict: PDFDict): string => {
      const parts: string[] = [];
      const visited = new Set<PDFDict>();
      let curr: PDFDict | undefined = dict;
      while (curr && !visited.has(curr)) {
        visited.add(curr);
        const tRaw = resolve(curr.get(PDFName.of('T')));
        if (tRaw !== undefined) {
          const segment = decodePdfTextNormalized(tRaw).trim();
          if (segment) {
            parts.push(segment);
          }
        }
        const parent = resolve(curr.get(PDFName.of('Parent')));
        curr = parent instanceof PDFDict ? parent : undefined;
      }
      return parts.reverse().join('.');
    };

    const readNumArray = (val: unknown): number[] => {
      const arr = resolve(val);
      if (!(arr instanceof PDFArray)) return [];
      const out: number[] = [];
      for (let i = 0; i < arr.size(); i++) {
        const item = resolve(arr.get(i));
        if (item instanceof PDFNumber) {
          out.push(item.asNumber());
        }
      }
      return out;
    };

    const readNameStr = (val: unknown): string => {
      const resolved = resolve(val);
      if (resolved instanceof PDFName) {
        return decodePdfNameHex(resolved.decodeText());
      }
      return decodePdfTextNormalized(resolved);
    };

    const readOptionalNumber = (val: unknown): number | undefined => {
      const resolved = resolve(val);
      if (resolved instanceof PDFNumber) {
        const n = resolved.asNumber();
        return Number.isFinite(n) ? n : undefined;
      }
      return undefined;
    };

    const decodePdfStringOrStream = (val: unknown): string => {
      const resolved = resolve(val);
      if (resolved instanceof PDFRawStream) {
        try {
          const bytes = decodePDFRawStream(resolved).decode();
          if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
            return new TextDecoder('utf-16be').decode(bytes.subarray(2));
          }
          if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
            return new TextDecoder('utf-16le').decode(bytes.subarray(2));
          }
          return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        } catch {
          return '';
        }
      }
      if (resolved instanceof PDFStream) {
        try {
          return new TextDecoder('utf-8', { fatal: false }).decode(resolved.getContents());
        } catch {
          return '';
        }
      }
      return decodePdfTextRaw(resolved);
    };

    const acroForm = resolve(pdfDoc.catalog.get(PDFName.of('AcroForm')));
    const hasXfaForm = Boolean(
      acroForm instanceof PDFDict && acroForm.get(PDFName.of('XFA'))
    );
    const acroFormFontMap =
      acroForm instanceof PDFDict
        ? extractFontResourceMap(acroForm.get(PDFName.of('DR')), resolve)
        : new Map<string, string>();
    const calculationOrder: string[] = [];
    if (acroForm instanceof PDFDict) {
      const coArr = resolve(acroForm.get(PDFName.of('CO')));
      if (coArr instanceof PDFArray) {
        const seenCo = new Set<string>();
        for (let ci = 0; ci < coArr.size(); ci++) {
          const coEntry = resolve(coArr.get(ci));
          if (coEntry instanceof PDFDict) {
            const qName = getFullQualifiedFieldName(coEntry);
            if (qName && !seenCo.has(qName)) {
              seenCo.add(qName);
              calculationOrder.push(qName);
            }
          }
        }
      }
    }
    let hasCustomFormJs = false;
    let hasRemainingSigWidget = false;
    const strippedWidgetDicts = new Set<PDFDict>();
    const strippedWidgetRefs = new Set<PDFRef>();
    const pageTabOrders: Record<number, PageTabOrderMode> = {};

    const extractWidgetAaMeta = (widgetDict: PDFDict): Partial<FormFieldConfig> => {
      // Collect /AA from widget and ancestors (child overrides parent per key)
      const chain: PDFDict[] = [];
      const visited = new Set<PDFDict>();
      let curr: PDFDict | undefined = widgetDict;
      let depth = 0;
      while (curr && !visited.has(curr) && depth < 16) {
        visited.add(curr);
        const aaObj = resolve(curr.get(PDFName.of('AA')));
        if (aaObj instanceof PDFDict) {
          chain.push(aaObj);
        }
        const parent = resolve(curr.get(PDFName.of('Parent')));
        curr = parent instanceof PDFDict ? parent : undefined;
        depth++;
      }
      if (chain.length === 0) return {};

      const rawAaScripts: FormRawAaScripts = {};
      const keys: Array<'F' | 'K' | 'V' | 'C'> = ['F', 'K', 'V', 'C'];
      for (const k of keys) {
        for (const aaDict of chain) {
          const actionObj = resolve(aaDict.get(PDFName.of(k)));
          if (!(actionObj instanceof PDFDict)) continue;
          const actionType = readNameStr(actionObj.get(PDFName.of('S')));
          const jsRaw = actionObj.get(PDFName.of('JS'));
          if ((actionType === 'JavaScript' || jsRaw !== undefined) && jsRaw !== undefined) {
            const jsStr = decodePdfStringOrStream(jsRaw);
            if (jsStr.trim().length > 0) {
              rawAaScripts[k] = jsStr;
              if (!isStandardAcrobatScript(jsStr)) {
                hasCustomFormJs = true;
              }
            }
            break;
          }
        }
      }

      if (Object.keys(rawAaScripts).length === 0) return {};

      const formatRule = rawAaScripts.F ? parseAcrobatFormatScript(rawAaScripts.F) : null;
      const validationRule = rawAaScripts.V ? parseAcrobatValidateScript(rawAaScripts.V) : null;
      const calculationRule = rawAaScripts.C ? parseAcrobatCalculateScript(rawAaScripts.C) : null;

      return {
        rawAaScripts,
        ...(formatRule ? { formatRule } : {}),
        ...(validationRule ? { validationRule } : {}),
        ...(calculationRule ? { calculationRule } : {}),
      };
    };

    for (let pIdx = 0; pIdx < pages.length; pIdx++) {
      const page = pages[pIdx];
      const pageNumber = pIdx + 1;
      const rawTabsName = readNameStr(page.node.get(PDFName.of('Tabs')));
      const pageTabMode: PageTabOrderMode =
        rawTabsName === 'R' ? 'R' : rawTabsName === 'C' ? 'C' : 'manual';
      pageTabOrders[pageNumber] = pageTabMode;
      let manualTabSeq = 0;

      const annotsRaw = resolve(page.node.get(PDFName.of('Annots')));
      if (!(annotsRaw instanceof PDFArray) || annotsRaw.size() === 0) continue;

      // Intersect CropBox with MediaBox to match PDF.js page.view exactly
      const mediaBox = page.getMediaBox();
      const cropBox = page.getCropBox();
      let bx = mediaBox.x;
      let by = mediaBox.y;
      let bx2 = mediaBox.x + mediaBox.width;
      let by2 = mediaBox.y + mediaBox.height;
      if (cropBox && cropBox.width > 0 && cropBox.height > 0) {
        const ix1 = Math.max(bx, cropBox.x);
        const iy1 = Math.max(by, cropBox.y);
        const ix2 = Math.min(bx2, cropBox.x + cropBox.width);
        const iy2 = Math.min(by2, cropBox.y + cropBox.height);
        if (ix2 - ix1 > 1 && iy2 - iy1 > 1) {
          bx = ix1;
          by = iy1;
          bx2 = ix2;
          by2 = iy2;
        }
      }
      const bw = Math.max(1, bx2 - bx);
      const bh = Math.max(1, by2 - by);
      const pageRot = normalizeOrthoDeg(page.getRotation().angle);
      const displayedW = pageRot === 90 || pageRot === 270 ? bh : bw;
      const displayedH = pageRot === 90 || pageRot === 270 ? bw : bh;

      const pageFontMap = extractFontResourceMap(
        page.node.get(PDFName.of('Resources')),
        resolve
      );

      const toPagePt = (pdfX: number, pdfY: number) => ({
        xPt: pdfX - bx,
        yPt: bh - (pdfY - by),
      });

      const clampPtToPage = (xPt: number, yPt: number) => ({
        xPt: Math.max(0, Math.min(bw, xPt)),
        yPt: Math.max(0, Math.min(bh, yPt)),
      });

      const toNormPoint = (pdfX: number, pdfY: number) => {
        const pt = clampPtToPage(pdfX - bx, bh - (pdfY - by));
        return {
          x: clamp01(pt.xPt / bw),
          y: clamp01(pt.yPt / bh),
        };
      };

      const clampPtBoxToNorm = (
        rawPtX: number,
        rawPtY: number,
        rawPtW: number,
        rawPtH: number
      ): { x: number; y: number; width: number; height: number } | null => {
        if (
          !Number.isFinite(rawPtX) ||
          !Number.isFinite(rawPtY) ||
          !Number.isFinite(rawPtW) ||
          !Number.isFinite(rawPtH)
        ) {
          return null;
        }
        if (rawPtW < 2 && rawPtH < 2) return null;
        if (rawPtX + rawPtW <= 0 || rawPtX >= bw || rawPtY + rawPtH <= 0 || rawPtY >= bh) {
          return null;
        }
        const left = Math.max(0, Math.min(bw, rawPtX));
        const top = Math.max(0, Math.min(bh, rawPtY));
        const right = Math.max(0, Math.min(bw, rawPtX + rawPtW));
        const bottom = Math.max(0, Math.min(bh, rawPtY + rawPtH));
        const cw = right - left;
        const ch = bottom - top;
        if (cw <= 0 || ch <= 0 || (cw < 2 && ch < 2)) {
          return null;
        }
        const nx = clamp01(left / bw);
        const ny = clamp01(top / bh);
        return {
          x: nx,
          y: ny,
          width: Math.min(1 - nx, clamp01(cw / bw)),
          height: Math.min(1 - ny, clamp01(ch / bh)),
        };
      };

      const toNormRect = (nums: number[]) => {
        if (nums.length < 4) return null;
        const minX = Math.min(nums[0], nums[2]);
        const maxX = Math.max(nums[0], nums[2]);
        const minY = Math.min(nums[1], nums[3]);
        const maxY = Math.max(nums[1], nums[3]);
        const rawPtX = minX - bx;
        const rawPtY = bh - (maxY - by);
        const rawPtW = maxX - minX;
        const rawPtH = maxY - minY;
        return clampPtBoxToNorm(rawPtX, rawPtY, rawPtW, rawPtH);
      };

      const remainingRefs: Array<ReturnType<PDFArray['get']>> = [];
      let pageModified = false;

      for (let i = 0; i < annotsRaw.size(); i++) {
        const rawEntry = annotsRaw.get(i);
        const dict = resolve(rawEntry);
        if (!(dict instanceof PDFDict)) {
          remainingRefs.push(rawEntry);
          continue;
        }

        const subtype = readNameStr(dict.get(PDFName.of('Subtype')));
        if (subtype === 'Link') {
          remainingRefs.push(rawEntry);
          continue;
        }
        if (subtype === 'Popup') {
          // Keep Popup entries attached to non-ingested parent annotations; skip routine Popups of ingested markups
          const popupParent = resolve(dict.get(PDFName.of('Parent')));
          const parentSub =
            popupParent instanceof PDFDict
              ? readNameStr(popupParent.get(PDFName.of('Subtype')))
              : '';
          if (parentSub && !INGESTABLE_SUBTYPES.has(parentSub)) {
            remainingRefs.push(rawEntry);
          }
          continue;
        }
        if (!subtype || !INGESTABLE_SUBTYPES.has(subtype)) {
          remainingRefs.push(rawEntry);
          warnings.push({
            page: pageNumber,
            subtype: subtype || '(missing)',
            category: 'preserved-native',
            detail: subtype
              ? `Unhandled /Subtype /${subtype} preserved natively in /Annots`
              : 'Annotation missing /Subtype preserved natively in /Annots',
          });
          continue;
        }

        // Skip Hidden (bit 2) and NoView (bit 6 / value 32) non-Widget annotations;
        // Widget form fields ingest their /F flags into FormFieldConfig instead of being dropped.
        const rawAnnotF = readOptionalNumber(dict.get(PDFName.of('F')));
        const annotFlags = rawAnnotF ?? 0;
        if (subtype !== 'Widget' && ((annotFlags & 2) !== 0 || (annotFlags & 32) !== 0)) {
          remainingRefs.push(rawEntry);
          warnings.push({
            page: pageNumber,
            subtype,
            category: 'preserved-native',
            detail: 'Hidden/NoView annotation preserved natively in /Annots',
          });
          continue;
        }
        const isNoRotate = (annotFlags & 16) !== 0;

        const ft = readNameStr(getInheritable(dict, 'FT'));

        const rectNums = readNumArray(dict.get(PDFName.of('Rect')));
        if (rectNums.length >= 4) {
          const rawW = Math.abs(rectNums[2] - rectNums[0]);
          const rawH = Math.abs(rectNums[3] - rectNums[1]);
          if (
            rawW < 2 &&
            rawH < 2 &&
            subtype !== 'Line' &&
            subtype !== 'Ink' &&
            subtype !== 'PolyLine'
          ) {
            pageModified = true;
            continue;
          }
        }

        const baseRect = toNormRect(rectNums);
        if (!baseRect && subtype !== 'Line' && subtype !== 'Ink' && subtype !== 'PolyLine') {
          if (rectNums.length >= 4) {
            pageModified = true;
          } else {
            remainingRefs.push(rawEntry);
            warnings.push({
              page: pageNumber,
              subtype,
              category: 'preserved-native',
              detail: 'Missing or invalid /Rect; preserved natively in /Annots',
            });
          }
          continue;
        }

        const rdNums = readNumArray(dict.get(PDFName.of('RD')));
        const insetRectNums = applyRectDifferences(rectNums, rdNums);
        const insetRect = toNormRect(insetRectNums) || baseRect;

        const cColor = parsePdfColorArray(dict.get(PDFName.of('C')), resolve);
        const icColor = parsePdfColorArray(dict.get(PDFName.of('IC')), resolve);
        const caNum = readOptionalNumber(dict.get(PDFName.of('CA')));
        const opacity = caNum !== undefined ? Math.max(0.05, Math.min(1, caNum)) : 1;

        const borderInfo = parseBorderStyle(dict, resolve);

        const beDict = resolve(dict.get(PDFName.of('BE')));
        const isCloudy =
          beDict instanceof PDFDict && readNameStr(beDict.get(PDFName.of('S'))) === 'C';

        const intent = readNameStr(dict.get(PDFName.of('IT')));
        const contents = decodePdfTextNormalized(resolve(dict.get(PDFName.of('Contents'))));

        // Merge AcroForm, Page, and Annotation DR font maps so /DA and /AP aliases resolve cleanly
        const annotFontMap = new Map<string, string>(acroFormFontMap);
        for (const [k, v] of pageFontMap.entries()) annotFontMap.set(k, v);
        const annotDrFonts = extractFontResourceMap(getInheritable(dict, 'DR'), resolve);
        for (const [k, v] of annotDrFonts.entries()) annotFontMap.set(k, v);

        const daRaw = decodePdfTextRaw(getInheritable(dict, 'DA'));
        const daStyle = parseDefaultAppearance(daRaw, annotFontMap);
        const dsRaw = decodePdfTextRaw(dict.get(PDFName.of('DS')));
        const dsStyle = parseCssStyleDeclarations(dsRaw);
        const rcRaw = decodePdfTextRaw(dict.get(PDFName.of('RC')));
        const rcParsed = rcRaw ? parseRichContent(rcRaw) : null;

        const apInfo = parseAppearanceStream(dict, rectNums, pdfDoc, resolve, annotFontMap);

        const parsedStroke = cColor.hex;
        const parsedFill = icColor.hex;

        const makeStyle = (overrides?: Partial<AnnotationStyle>): AnnotationStyle => ({
          strokeColor: parsedStroke || '#2563EB',
          fillColor: parsedFill || 'transparent',
          opacity,
          strokeWidth: borderInfo.explicitWidth ?? apInfo.strokeWidth ?? 2,
          fontSize: daStyle.fontSize || 12,
          textColor: daStyle.textColor || parsedStroke || '#0F172A',
          ...overrides,
        });

        const nextId = () => `ingested-${baseTime}-${pageNumber}-${seq++}`;
        let created: PdfAnnotation | null = null;
        let preserveRawWidgetEntry = false;
        let preservedWarningRecorded = false;
        let widgetMkRotCcw: number | undefined;

        if (subtype === 'FreeText' && baseRect) {
          const clNums = readNumArray(dict.get(PDFName.of('CL')));
          const qNum = readOptionalNumber(dict.get(PDFName.of('Q')));
          const qAlign: TextAlignment | undefined =
            qNum === 1 ? 'center' : qNum === 2 ? 'right' : qNum === 0 ? 'left' : undefined;

          // Resolve fill color: on FreeText, /C is the background fill ([] = transparent)
          const ftFillColor =
            cColor.presence === 'color' && cColor.hex
              ? cColor.hex
              : cColor.presence === 'empty'
              ? 'transparent'
              : apInfo.hasVisibleFill && apInfo.fillColor
              ? apInfo.fillColor
              : 'transparent';
          const hasFtFill = ftFillColor !== 'transparent';
          const ftFillOpacity = hasFtFill ? apInfo.fillOpacity ?? 1 : 0;

          // Resolve border stroke color & width
          const hasExplicitZeroBorder = borderInfo.explicitWidth === 0;
          const inferredBorderColor =
            (apInfo.hasVisibleStroke && apInfo.strokeColor) || daStyle.strokeColor || null;

          let freeTextKind: 'callout' | 'typewriter' | 'textbox';
          if (intent === 'FreeTextCallout' || clNums.length >= 4) {
            freeTextKind = 'callout';
          } else if (intent === 'FreeTextTypewriter') {
            freeTextKind = 'typewriter';
          } else if (intent === 'FreeText' || !intent) {
            const hasBoxChrome =
              hasFtFill ||
              (apInfo.hasVisibleStroke && !hasExplicitZeroBorder) ||
              (borderInfo.explicitWidth !== undefined &&
                borderInfo.explicitWidth > 0 &&
                Boolean(inferredBorderColor));
            freeTextKind = hasBoxChrome ? 'textbox' : 'typewriter';
          } else {
            freeTextKind = 'textbox';
          }

          // Reconcile text content from /RC, /Contents, and /AP /N
          const rcText = rcParsed?.text ?? '';
          const rcMatchesContents =
            Boolean(rcParsed) &&
            rcText.length > 0 &&
            (!contents ||
              normalizeTextForComparison(rcText) === normalizeTextForComparison(contents));
          let resolvedText = rcMatchesContents
            ? rcText
            : contents || (apInfo.extractedTextLines.length > 0 ? apInfo.extractedTextLines.join('\n') : '');

          // Preserve Foxit visual soft-wraps for multi-line typewriter boxes whose /Contents omitted newlines
          let usedApLineBreaks = false;
          if (
            freeTextKind === 'typewriter' &&
            resolvedText.length > 0 &&
            !resolvedText.includes('\n') &&
            apInfo.extractedTextLines.length >= 2
          ) {
            const apJoined = apInfo.extractedTextLines.join('\n');
            if (
              normalizeTextForComparison(apJoined) === normalizeTextForComparison(resolvedText) &&
              apInfo.extractedTextLines.every((l) => l.trim().length > 0)
            ) {
              resolvedText = apJoined;
              usedApLineBreaks = true;
            }
          }

          // Reconcile font size across /AP /N (actual rendered size), /RC, /DS, and /DA
          const apFontSize = apInfo.hasTextOps ? apInfo.dominantTextFontSizePt : undefined;
          const rcFontSize = rcParsed?.dominantStyle.fontSize;
          const dsFontSize = dsStyle.fontSize;
          const daFontSize = daStyle.fontSize;
          const metaFontSize = rcFontSize ?? dsFontSize ?? daFontSize;
          const bboxScaleDrift = Math.max(
            Math.abs(apInfo.bboxToRectScaleX - 1),
            Math.abs(apInfo.bboxToRectScaleY - 1)
          );

          let resolvedFontSize: number;
          let runFontScaleFactor = 1;
          if (apFontSize !== undefined) {
            if (
              metaFontSize === undefined ||
              bboxScaleDrift > 0.05 ||
              Math.abs(apFontSize - metaFontSize) / Math.max(1, metaFontSize) > 0.08
            ) {
              resolvedFontSize = apFontSize;
              if (metaFontSize !== undefined && metaFontSize > 0) {
                runFontScaleFactor = apFontSize / metaFontSize;
              }
            } else {
              resolvedFontSize = rcFontSize ?? dsFontSize ?? apFontSize ?? daFontSize ?? 12;
            }
          } else {
            resolvedFontSize = metaFontSize ?? 12;
          }
          resolvedFontSize = Math.max(4, Math.min(300, Math.round(resolvedFontSize * 10) / 10));

          const resolvedTextColor =
            (apInfo.hasTextOps && apInfo.dominantTextColor) ||
            rcParsed?.dominantStyle.textColor ||
            dsStyle.textColor ||
            daStyle.textColor ||
            '#0F172A';

          const resolvedTextOpacity =
            apInfo.dominantTextOpacity ??
            rcParsed?.dominantStyle.textOpacity ??
            dsStyle.textOpacity;

          const resolvedFontFamily =
            (apInfo.hasTextOps && apInfo.dominantFontFamily) ||
            rcParsed?.dominantStyle.fontFamily ||
            dsStyle.fontFamily ||
            daStyle.fontFamily ||
            STANDARD_PDF_FONT_HELVETICA;

          const resolvedFontWeight =
            (apInfo.hasTextOps && apInfo.dominantFontWeight) ||
            rcParsed?.dominantStyle.fontWeight ||
            dsStyle.fontWeight ||
            daStyle.fontWeight ||
            'normal';

          const resolvedFontStyle =
            (apInfo.hasTextOps && apInfo.dominantFontStyle) ||
            rcParsed?.dominantStyle.fontStyle ||
            dsStyle.fontStyle ||
            daStyle.fontStyle ||
            'normal';

          const resolvedUnderline =
            rcParsed?.dominantStyle.underline ?? dsStyle.underline;
          const resolvedStrikethrough =
            rcParsed?.dominantStyle.strikethrough ?? dsStyle.strikethrough;
          const resolvedCharScaleX =
            apInfo.dominantCharScaleX ??
            rcParsed?.dominantStyle.charScaleX ??
            dsStyle.charScaleX ??
            daStyle.charScaleX;
          const resolvedLetterSpacing =
            rcParsed?.dominantStyle.letterSpacing ??
            dsStyle.letterSpacing ??
            daStyle.letterSpacing;
          const resolvedWordSpacing =
            rcParsed?.dominantStyle.wordSpacing ??
            dsStyle.wordSpacing ??
            daStyle.wordSpacing;
          const resolvedLineHeight =
            rcParsed?.dominantStyle.lineHeight ??
            dsStyle.lineHeight ??
            apInfo.estimatedLineHeight;
          const resolvedTextAlign: TextAlignment =
            rcParsed?.textAlign || dsStyle.textAlign || qAlign || 'left';

          // Rotation: PDF text baseline CCW angle -> HezPDF pre-page-rotation CW angle
          const dictRot =
            readOptionalNumber(dict.get(PDFName.of('Rotate'))) ??
            readOptionalNumber(dict.get(PDFName.of('Rotation')));
          const textCcwDeg: 0 | 90 | 180 | 270 =
            apInfo.dominantTextCcwDeg !== undefined
              ? apInfo.dominantTextCcwDeg
              : apInfo.apMatrixCcwDeg !== undefined && apInfo.apMatrixCcwDeg !== 0
              ? apInfo.apMatrixCcwDeg
              : dictRot !== undefined
              ? normalizeOrthoDeg(dictRot)
              : isNoRotate && pageRot !== 0
              ? pageRot
              : 0;
          const rawCwRotation = normalizeOrthoDeg(-textCcwDeg);

          // Border styling per FreeText kind
          let resolvedStrokeColor: string;
          let resolvedStrokeWidth: number;
          let resolvedBorderOpacity: number;
          const resolvedLineStyle = borderInfo.lineStyle || apInfo.strokeLineStyle || 'solid';

          if (freeTextKind === 'typewriter') {
            const showTwBorder =
              !hasExplicitZeroBorder && apInfo.hasVisibleStroke && Boolean(apInfo.strokeColor);
            resolvedStrokeColor = showTwBorder ? apInfo.strokeColor! : 'transparent';
            resolvedStrokeWidth = showTwBorder
              ? Math.max(0.5, borderInfo.explicitWidth ?? apInfo.strokeWidth ?? 1)
              : 1;
            resolvedBorderOpacity = showTwBorder ? apInfo.strokeOpacity ?? 1 : 0;
          } else {
            const hasVisibleBorder =
              !hasExplicitZeroBorder &&
              (apInfo.hasVisibleStroke ||
                (borderInfo.explicitWidth !== undefined && borderInfo.explicitWidth > 0) ||
                Boolean(daStyle.strokeColor) ||
                (!apInfo.hasAppearance && !hasFtFill));
            resolvedStrokeColor = hasVisibleBorder
              ? inferredBorderColor ||
                (freeTextKind === 'callout' ? resolvedTextColor || '#DC2626' : '#2563EB')
              : 'transparent';
            resolvedStrokeWidth = hasVisibleBorder
              ? Math.max(
                  0.5,
                  borderInfo.explicitWidth ?? apInfo.strokeWidth ?? daStyle.lineWidth ?? 1.5
                )
              : 1;
            resolvedBorderOpacity = hasVisibleBorder ? apInfo.strokeOpacity ?? 1 : 0;
          }

          const ftStyle: AnnotationStyle = {
            strokeColor: resolvedStrokeColor,
            fillColor: ftFillColor,
            opacity,
            borderOpacity: resolvedBorderOpacity,
            fillOpacity: ftFillOpacity,
            strokeWidth: resolvedStrokeWidth,
            lineStyle: resolvedLineStyle,
            fontSize: resolvedFontSize,
            fontFamily: resolvedFontFamily,
            fontWeight: resolvedFontWeight,
            fontStyle: resolvedFontStyle,
            textColor: resolvedTextColor,
            textAlign: resolvedTextAlign,
            ...(resolvedTextOpacity !== undefined ? { textOpacity: resolvedTextOpacity } : {}),
            ...(resolvedUnderline ? { underline: true } : {}),
            ...(resolvedStrikethrough ? { strikethrough: true } : {}),
            ...(resolvedCharScaleX !== undefined && resolvedCharScaleX !== 100
              ? { charScaleX: resolvedCharScaleX }
              : {}),
            ...(resolvedLetterSpacing !== undefined ? { letterSpacing: resolvedLetterSpacing } : {}),
            ...(resolvedWordSpacing !== undefined ? { wordSpacing: resolvedWordSpacing } : {}),
            ...(resolvedLineHeight !== undefined ? { lineHeight: resolvedLineHeight } : {}),
          };

          // Attach inline rich runs only when /RC matches final text and contains per-run overrides
          let resolvedRuns: RichTextRun[] | undefined;
          if (rcMatchesContents && !usedApLineBreaks && rcParsed && rcParsed.runs.length > 0) {
            const scaledRuns = scaleRichRunsFontSize(rcParsed.runs, runFontScaleFactor);
            const normalizedRuns = normalizeRuns(scaledRuns, ftStyle);
            if (hasAnyRunStyleOverride(normalizedRuns)) {
              resolvedRuns = normalizedRuns;
            }
          }

          const ftRect = insetRect || baseRect;

          // Detect unflattened proprietary symbol-font FreeText/Typewriter annotations
          // (e.g., Foxit Wingdings 2 capital "P" checkmarks) and convert them to native vector stamps.
          const rawFontName =
            (apInfo.hasTextOps && apInfo.dominantRawFontName) ||
            rcParsed?.dominantStyle.rawFontFamily ||
            dsStyle.rawFontFamily ||
            daStyle.rawFontName ||
            '';
          const trimmedFreeText = resolvedText.trim();
          const matchedSymbol =
            trimmedFreeText.length === 1 && rawFontName
              ? resolveProprietarySymbolGlyph(rawFontName, trimmedFreeText)
              : undefined;

          if (matchedSymbol) {
            const stampSizePt = Math.max(8, Math.min(300, resolvedFontSize * 0.70));
            let stampRect: { x: number; y: number; width: number; height: number } | null = null;
            if (apInfo.firstTextOriginPdf) {
              const rad = (textCcwDeg * Math.PI) / 180;
              const ux = Math.cos(rad);
              const uy = Math.sin(rad);
              const upX = -uy;
              const upY = ux;
              const centerPdfX =
                apInfo.firstTextOriginPdf.x +
                ux * (resolvedFontSize * 0.36) +
                upX * (resolvedFontSize * 0.40);
              const centerPdfY =
                apInfo.firstTextOriginPdf.y +
                uy * (resolvedFontSize * 0.36) +
                upY * (resolvedFontSize * 0.40);
              const centerPt = toPagePt(centerPdfX, centerPdfY);
              stampRect = clampPtBoxToNorm(
                centerPt.xPt - stampSizePt / 2,
                centerPt.yPt - stampSizePt / 2,
                stampSizePt,
                stampSizePt
              );
            }
            if (!stampRect) {
              const ftCenterXPt = (ftRect.x + ftRect.width / 2) * bw;
              const ftCenterYPt = (ftRect.y + ftRect.height / 2) * bh;
              stampRect =
                clampPtBoxToNorm(
                  ftCenterXPt - stampSizePt / 2,
                  ftCenterYPt - stampSizePt / 2,
                  stampSizePt,
                  stampSizePt
                ) || ftRect;
            }
            created = {
              id: nextId(),
              type: 'image-stamp',
              pageNumber,
              ...stampRect,
              ...(rawCwRotation !== 0 ? { rotation: rawCwRotation } : {}),
              stampSymbolId: matchedSymbol.id,
              text: matchedSymbol.name,
              style: makeStyle({
                strokeColor: resolvedTextColor,
                textColor: resolvedTextColor,
                fillColor: 'transparent',
                fillOpacity: 0,
                borderOpacity: 0,
                opacity,
                textOpacity: resolvedTextOpacity ?? 1,
              }),
              createdAt: baseTime + seq,
            };
          } else if (freeTextKind === 'callout') {
            const ptr = clNums.length >= 2 ? toNormPoint(clNums[0], clNums[1]) : undefined;
            created = {
              id: nextId(),
              type: 'callout',
              pageNumber,
              ...ftRect,
              ...(rawCwRotation !== 0 ? { rotation: rawCwRotation } : {}),
              pointerX: ptr?.x,
              pointerY: ptr?.y,
              text: resolvedText,
              textAlign: resolvedTextAlign,
              ...(resolvedRuns ? { runs: resolvedRuns } : {}),
              style: ftStyle,
              createdAt: baseTime + seq,
            };
          } else if (freeTextKind === 'typewriter') {
            created = {
              id: nextId(),
              type: 'typewriter',
              pageNumber,
              ...ftRect,
              ...(rawCwRotation !== 0 ? { rotation: rawCwRotation } : {}),
              text: resolvedText,
              textAlign: resolvedTextAlign,
              ...(resolvedRuns ? { runs: resolvedRuns } : {}),
              style: ftStyle,
              createdAt: baseTime + seq,
            };
          } else {
            created = {
              id: nextId(),
              type: 'textbox',
              pageNumber,
              ...ftRect,
              ...(rawCwRotation !== 0 ? { rotation: rawCwRotation } : {}),
              text: resolvedText,
              textAlign: resolvedTextAlign,
              ...(resolvedRuns ? { runs: resolvedRuns } : {}),
              style: ftStyle,
              createdAt: baseTime + seq,
            };
          }
        } else if (subtype === 'Text' && baseRect) {
          const minW = Math.max(baseRect.width, 140 / bw);
          const minH = Math.max(baseRect.height, 54 / bh);
          created = {
            id: nextId(),
            type: 'textbox',
            pageNumber,
            x: Math.min(1 - Math.min(0.9, minW), baseRect.x),
            y: Math.min(1 - Math.min(0.9, minH), baseRect.y),
            width: Math.min(0.9, minW),
            height: Math.min(0.9, minH),
            text: contents || 'Sticky Note',
            style: makeStyle({
              strokeColor: parsedStroke || '#D97706',
              fillColor: '#FEF9C3',
              borderOpacity: 1,
              fillOpacity: 1,
              strokeWidth: 1.5,
            }),
            createdAt: baseTime + seq,
          };
        } else if ((subtype === 'Square' || subtype === 'Circle' || subtype === 'Polygon') && baseRect) {
          const shapeRect =
            (subtype === 'Square' || subtype === 'Circle') && insetRect ? insetRect : baseRect;
          const shapeFillColor =
            icColor.presence === 'color' && icColor.hex
              ? icColor.hex
              : icColor.presence === 'empty'
              ? 'transparent'
              : apInfo.hasVisibleFill && apInfo.fillColor
              ? apInfo.fillColor
              : 'transparent';
          const hasShapeFill = shapeFillColor !== 'transparent';
          const hasZeroBorder = borderInfo.explicitWidth === 0;
          const hasShapeStroke =
            !hasZeroBorder &&
            cColor.presence !== 'empty' &&
            (cColor.presence === 'color' || apInfo.hasVisibleStroke || !hasShapeFill);
          const shapeStrokeColor = hasShapeStroke
            ? cColor.hex ||
              apInfo.strokeColor ||
              (subtype === 'Polygon' ? '#DC2626' : '#2563EB')
            : 'transparent';
          const shapeStrokeWidth = hasShapeStroke
            ? Math.max(0.5, borderInfo.explicitWidth ?? apInfo.strokeWidth ?? 2)
            : 1;
          const shapeBorderOpacity = hasShapeStroke ? apInfo.strokeOpacity ?? 1 : 0;
          const shapeFillOpacity = hasShapeFill ? apInfo.fillOpacity ?? 1 : 0;
          const shapeLineStyle = borderInfo.lineStyle || apInfo.strokeLineStyle || 'solid';

          const shapeStyle = makeStyle({
            strokeColor: shapeStrokeColor,
            fillColor: shapeFillColor,
            strokeWidth: shapeStrokeWidth,
            borderOpacity: shapeBorderOpacity,
            fillOpacity: shapeFillOpacity,
            lineStyle: shapeLineStyle,
          });

          if (subtype === 'Polygon' && !isCloudy && intent !== 'PolygonCloud' && !hasShapeFill) {
            const verts = readNumArray(dict.get(PDFName.of('Vertices')));
            if (verts.length >= 6) {
              const rawPts: Array<{ xPt: number; yPt: number }> = [];
              for (let k = 0; k + 1 < verts.length; k += 2) {
                rawPts.push(toPagePt(verts[k], verts[k + 1]));
              }
              if (rawPts.length >= 3) {
                // Close polygon path
                const closed = [...rawPts, rawPts[0]].map((pt) => {
                  const cpt = clampPtToPage(pt.xPt, pt.yPt);
                  return { x: clamp01(cpt.xPt / bw), y: clamp01(cpt.yPt / bh) };
                });
                const allX = closed.map((p) => p.x);
                const allY = closed.map((p) => p.y);
                const minX = Math.min(...allX);
                const maxX = Math.max(...allX);
                const minY = Math.min(...allY);
                const maxY = Math.max(...allY);
                created = {
                  id: nextId(),
                  type: 'ink',
                  pageNumber,
                  x: clamp01(minX),
                  y: clamp01(minY),
                  width: Math.min(1 - clamp01(minX), Math.max(0.004, maxX - minX)),
                  height: Math.min(1 - clamp01(minY), Math.max(0.004, maxY - minY)),
                  inkPaths: [closed],
                  style: shapeStyle,
                  createdAt: baseTime + seq,
                };
              }
            }
          }

          if (!created) {
            if (subtype === 'Polygon' && !isCloudy && intent !== 'PolygonCloud') {
              warnings.push({
                page: pageNumber,
                subtype,
                category: 'fallback',
                detail: hasShapeFill
                  ? 'Filled /Polygon approximated as bounding-box rect'
                  : '/Polygon lacked valid /Vertices; fell back to bounding-box rect',
              });
            }
            const shapeType =
              subtype === 'Circle'
                ? 'oval'
                : isCloudy || intent === 'SquareCloud' || intent === 'PolygonCloud'
                ? 'cloud'
                : 'rect';
            created = {
              id: nextId(),
              type: shapeType,
              pageNumber,
              ...shapeRect,
              style: shapeStyle,
              createdAt: baseTime + seq,
            };
          }
        } else if (subtype === 'Line') {
          const lNums = readNumArray(dict.get(PDFName.of('L')));
          if (lNums.length < 4 && !baseRect) {
            if (rectNums.length >= 4) {
              pageModified = true;
            } else {
              remainingRefs.push(rawEntry);
              warnings.push({
                page: pageNumber,
                subtype,
                category: 'preserved-native',
                detail: 'Missing /L endpoints and /Rect; preserved natively in /Annots',
              });
            }
            continue;
          }

          if (lNums.length < 4 && baseRect) {
            warnings.push({
              page: pageNumber,
              subtype,
              category: 'fallback',
              detail: '/Line missing /L endpoints; fell back to /Rect diagonal',
            });
          }

          const rawP1 =
            lNums.length >= 4
              ? toPagePt(lNums[0], lNums[1])
              : { xPt: baseRect!.x * bw, yPt: baseRect!.y * bh };
          const rawP2 =
            lNums.length >= 4
              ? toPagePt(lNums[2], lNums[3])
              : {
                  xPt: (baseRect!.x + baseRect!.width) * bw,
                  yPt: (baseRect!.y + baseRect!.height) * bh,
                };

          const lineMinX = Math.min(rawP1.xPt, rawP2.xPt);
          const lineMaxX = Math.max(rawP1.xPt, rawP2.xPt);
          const lineMinY = Math.min(rawP1.yPt, rawP2.yPt);
          const lineMaxY = Math.max(rawP1.yPt, rawP2.yPt);
          if (
            (lineMaxX - lineMinX < 2 && lineMaxY - lineMinY < 2) ||
            lineMaxX <= 0 ||
            lineMinX >= bw ||
            lineMaxY <= 0 ||
            lineMinY >= bh
          ) {
            pageModified = true;
            continue;
          }

          const cp1 = clampPtToPage(rawP1.xPt, rawP1.yPt);
          const cp2 = clampPtToPage(rawP2.xPt, rawP2.yPt);
          if (Math.abs(cp2.xPt - cp1.xPt) < 2 && Math.abs(cp2.yPt - cp1.yPt) < 2) {
            pageModified = true;
            continue;
          }

          const p1 = { x: clamp01(cp1.xPt / bw), y: clamp01(cp1.yPt / bh) };
          const p2 = { x: clamp01(cp2.xPt / bw), y: clamp01(cp2.yPt / bh) };

          const leRaw = resolve(dict.get(PDFName.of('LE')));
          let le0 = 'None';
          let le1 = 'None';
          if (leRaw instanceof PDFArray) {
            if (leRaw.size() > 0) le0 = readNameStr(leRaw.get(0));
            if (leRaw.size() > 1) le1 = readNameStr(leRaw.get(1));
          }
          const hasCapFill = icColor.presence === 'color' || apInfo.hasVisibleFill;
          let startCapInfo = mapPdfLineEndingToCap(le0, hasCapFill);
          let endCapInfo = mapPdfLineEndingToCap(le1, hasCapFill);

          const isArrowEnd = /Arrow/i.test(le1);
          const isArrowStart = /Arrow/i.test(le0);

          let startPt = p1;
          let endPt = p2;
          let lineType: 'line' | 'arrow' | 'distance' = 'line';
          if (intent === 'LineDimension') {
            lineType = 'distance';
          } else if (isArrowEnd || isArrowStart) {
            lineType = 'arrow';
            if (isArrowStart && !isArrowEnd) {
              startPt = p2;
              endPt = p1;
              const tmp = startCapInfo;
              startCapInfo = endCapInfo;
              endCapInfo = tmp;
            }
          }

          const lineStrokeColor =
            cColor.hex || apInfo.strokeColor || (lineType === 'arrow' ? '#DC2626' : '#2563EB');
          const lineStrokeWidth = Math.max(
            0.5,
            borderInfo.explicitWidth ?? apInfo.strokeWidth ?? 2
          );
          const lineStyle = borderInfo.lineStyle || apInfo.strokeLineStyle || 'solid';

          const minNormX = Math.min(startPt.x, endPt.x);
          const minNormY = Math.min(startPt.y, endPt.y);
          created = {
            id: nextId(),
            type: lineType,
            pageNumber,
            x: startPt.x,
            y: startPt.y,
            x2: endPt.x,
            y2: endPt.y,
            width: Math.min(1 - minNormX, Math.abs(endPt.x - startPt.x)),
            height: Math.min(1 - minNormY, Math.abs(endPt.y - startPt.y)),
            style: makeStyle({
              strokeColor: lineStrokeColor,
              fillColor: icColor.hex || 'transparent',
              strokeWidth: lineStrokeWidth,
              borderOpacity: apInfo.strokeOpacity ?? 1,
              fillOpacity: icColor.hex ? 1 : 0,
              lineStyle,
              ...(startCapInfo.cap !== 'none'
                ? {
                    lineStartCap: startCapInfo.cap,
                    ...(startCapInfo.align ? { lineStartCapAlign: startCapInfo.align } : {}),
                  }
                : {}),
              ...(endCapInfo.cap !== 'none'
                ? {
                    lineEndCap: endCapInfo.cap,
                    ...(endCapInfo.align ? { lineEndCapAlign: endCapInfo.align } : {}),
                  }
                : {}),
            }),
            createdAt: baseTime + seq,
          };
        } else if (subtype === 'Highlight' && baseRect) {
          const qp = readNumArray(dict.get(PDFName.of('QuadPoints')));
          const rects: Array<{ x: number; y: number; width: number; height: number }> = [];
          for (let q = 0; q + 7 < qp.length; q += 8) {
            const xs = [qp[q], qp[q + 2], qp[q + 4], qp[q + 6]];
            const ys = [qp[q + 1], qp[q + 3], qp[q + 5], qp[q + 7]];
            const r = toNormRect([
              Math.min(...xs),
              Math.min(...ys),
              Math.max(...xs),
              Math.max(...ys),
            ]);
            if (r) rects.push(r);
          }

          const isSingleAreaBox = rects.length === 0 && baseRect.height * bh > 28;
          const hlColor = cColor.hex || apInfo.fillColor || '#FFED00';
          created = {
            id: nextId(),
            type: isSingleAreaBox ? 'area-highlight' : 'highlight',
            pageNumber,
            ...baseRect,
            rects: isSingleAreaBox ? undefined : rects.length > 0 ? rects : [baseRect],
            text: contents || undefined,
            style: makeStyle({
              fillColor: hlColor,
              strokeColor: hlColor,
              borderOpacity: 0,
              fillOpacity: apInfo.fillOpacity ?? 1,
              opacity: Math.min(1, caNum !== undefined ? opacity : 0.85),
            }),
            createdAt: baseTime + seq,
          };
        } else if (
          (subtype === 'Underline' || subtype === 'StrikeOut' || subtype === 'Squiggly') &&
          baseRect
        ) {
          const markupQp = readNumArray(dict.get(PDFName.of('QuadPoints')));
          if (subtype === 'Squiggly') {
            warnings.push({
              page: pageNumber,
              subtype,
              category: 'fallback',
              detail: '/Squiggly approximated as dotted line',
            });
          } else if (markupQp.length > 8) {
            warnings.push({
              page: pageNumber,
              subtype,
              category: 'fallback',
              detail: `Multi-line /${subtype} QuadPoints collapsed to single line`,
            });
          }
          const yFrac = subtype === 'StrikeOut' ? 0.5 : 0.92;
          const ly = clamp01(baseRect.y + baseRect.height * yFrac);
          created = {
            id: nextId(),
            type: 'line',
            pageNumber,
            x: baseRect.x,
            y: ly,
            x2: clamp01(baseRect.x + baseRect.width),
            y2: ly,
            width: baseRect.width,
            height: 0.01,
            style: makeStyle({
              strokeColor:
                cColor.hex ||
                apInfo.strokeColor ||
                (subtype === 'StrikeOut' ? '#DC2626' : '#16A34A'),
              strokeWidth: Math.max(0.75, borderInfo.explicitWidth ?? apInfo.strokeWidth ?? 1.5),
              borderOpacity: apInfo.strokeOpacity ?? 1,
              lineStyle: subtype === 'Squiggly' ? 'dotted' : borderInfo.lineStyle || 'solid',
            }),
            createdAt: baseTime + seq,
          };
        } else if (subtype === 'Ink' || subtype === 'PolyLine') {
          const rawPtPaths: Array<Array<{ xPt: number; yPt: number }>> = [];
          if (subtype === 'Ink') {
            const inkList = resolve(dict.get(PDFName.of('InkList')));
            if (inkList instanceof PDFArray) {
              for (let s = 0; s < inkList.size(); s++) {
                const ptsRaw = readNumArray(inkList.get(s));
                const path: Array<{ xPt: number; yPt: number }> = [];
                for (let k = 0; k + 1 < ptsRaw.length; k += 2) {
                  path.push(toPagePt(ptsRaw[k], ptsRaw[k + 1]));
                }
                if (path.length >= 2) rawPtPaths.push(path);
              }
            }
          } else {
            const verts = readNumArray(dict.get(PDFName.of('Vertices')));
            const path: Array<{ xPt: number; yPt: number }> = [];
            for (let k = 0; k + 1 < verts.length; k += 2) {
              path.push(toPagePt(verts[k], verts[k + 1]));
            }
            if (path.length >= 2) rawPtPaths.push(path);
          }

          if (rawPtPaths.length > 0) {
            const allRawX = rawPtPaths.flatMap((p) => p.map((pt) => pt.xPt));
            const allRawY = rawPtPaths.flatMap((p) => p.map((pt) => pt.yPt));
            const rawMinX = Math.min(...allRawX);
            const rawMaxX = Math.max(...allRawX);
            const rawMinY = Math.min(...allRawY);
            const rawMaxY = Math.max(...allRawY);

            if (
              (rawMaxX - rawMinX < 2 && rawMaxY - rawMinY < 2) ||
              rawMaxX <= 0 ||
              rawMinX >= bw ||
              rawMaxY <= 0 ||
              rawMinY >= bh
            ) {
              pageModified = true;
              continue;
            }

            const paths = rawPtPaths.map((p) =>
              p.map((pt) => {
                const cpt = clampPtToPage(pt.xPt, pt.yPt);
                return { x: clamp01(cpt.xPt / bw), y: clamp01(cpt.yPt / bh) };
              })
            );
            const allX = paths.flatMap((p) => p.map((pt) => pt.x));
            const allY = paths.flatMap((p) => p.map((pt) => pt.y));
            const minX = Math.min(...allX);
            const maxX = Math.max(...allX);
            const minY = Math.min(...allY);
            const maxY = Math.max(...allY);
            const clampedDxPt = (maxX - minX) * bw;
            const clampedDyPt = (maxY - minY) * bh;
            if (clampedDxPt < 2 && clampedDyPt < 2) {
              pageModified = true;
              continue;
            }
            const nx = clamp01(minX);
            const ny = clamp01(minY);
            const inkWidth = Math.min(1 - nx, Math.max(0.004, maxX - minX));
            const inkHeight = Math.min(1 - ny, Math.max(0.004, maxY - minY));
            created = {
              id: nextId(),
              type: 'ink',
              pageNumber,
              x: nx,
              y: ny,
              width: inkWidth,
              height: inkHeight,
              inkPaths: paths,
              style: makeStyle({
                strokeColor: cColor.hex || apInfo.strokeColor || '#2563EB',
                strokeWidth: Math.max(0.5, borderInfo.explicitWidth ?? apInfo.strokeWidth ?? 2),
                borderOpacity: apInfo.strokeOpacity ?? 1,
                lineStyle: borderInfo.lineStyle || apInfo.strokeLineStyle || 'solid',
              }),
              createdAt: baseTime + seq,
            };
          } else if (baseRect) {
            warnings.push({
              page: pageNumber,
              subtype,
              category: 'fallback',
              detail: `/${subtype} had no valid path vertices; fell back to plain rect`,
            });
            created = {
              id: nextId(),
              type: 'rect',
              pageNumber,
              ...baseRect,
              style: makeStyle({
                strokeColor: cColor.hex || apInfo.strokeColor || '#2563EB',
                borderOpacity: apInfo.strokeOpacity ?? 1,
              }),
              createdAt: baseTime + seq,
            };
          }
        } else if (subtype === 'Stamp' && baseRect) {
          const stampName = readNameStr(dict.get(PDFName.of('Name')));
          const subj = decodePdfTextNormalized(resolve(dict.get(PDFName.of('Subj'))));
          const stampAuthor = decodePdfTextNormalized(resolve(dict.get(PDFName.of('T'))));
          const stampCreatedDate = decodePdfTextNormalized(
            resolve(dict.get(PDFName.of('CreationDate')))
          );
          const stampModifiedDate = decodePdfTextNormalized(resolve(dict.get(PDFName.of('M'))));

          const extractedStampResult = await extractStampAppearance(dict, rectNums, pdfDoc, resolve);
          if (extractedStampResult.ok) {
            const extractedStamp = extractedStampResult.appearance;
            const stampMeta: NonNullable<PdfAnnotation['stampMeta']> = {
              ...(stampName ? { name: stampName } : {}),
              ...(subj ? { subject: subj } : {}),
              ...(stampAuthor ? { author: stampAuthor } : {}),
              ...(intent ? { intent } : {}),
              ...(contents ? { contents } : {}),
              ...(stampCreatedDate ? { createdDate: stampCreatedDate } : {}),
              ...(stampModifiedDate ? { modifiedDate: stampModifiedDate } : {}),
              ...(rawAnnotF !== undefined ? { flags: rawAnnotF } : {}),
            };
            created = {
              id: nextId(),
              type: 'image-stamp',
              pageNumber,
              ...baseRect,
              appearancePdfBase64: extractedStamp.appearancePdfBase64,
              appearanceBBox: extractedStamp.appearanceBBox,
              ...(extractedStamp.imageDataUrl
                ? { imageDataUrl: extractedStamp.imageDataUrl }
                : {}),
              ...(Object.keys(stampMeta).length > 0 ? { stampMeta } : {}),
              style: makeStyle({
                strokeColor: 'transparent',
                strokeWidth: 0,
                borderOpacity: 0,
                fillColor: 'transparent',
                fillOpacity: 0,
                opacity: extractedStamp.effectiveOpacity,
                ...(extractedStamp.effectiveBlendMode
                  ? { blendMode: extractedStamp.effectiveBlendMode }
                  : {}),
              }),
              createdAt: baseTime + seq,
            };
          } else {
            warnings.push({
              page: pageNumber,
              subtype,
              category: 'fallback',
              detail: `Fell back to synthetic text stamp (${extractedStampResult.reason})`,
            });
            const label = (contents || subj || stampName || 'APPROVED')
              .replace(/^SB/, '')
              .toUpperCase();
            const stampDictRot =
              readOptionalNumber(dict.get(PDFName.of('Rotate'))) ??
              readOptionalNumber(dict.get(PDFName.of('Rotation')));
            const stampCcw =
              apInfo.dominantTextCcwDeg ??
              (apInfo.apMatrixCcwDeg !== undefined && apInfo.apMatrixCcwDeg !== 0
                ? apInfo.apMatrixCcwDeg
                : undefined) ??
              (stampDictRot !== undefined ? normalizeOrthoDeg(stampDictRot) : undefined) ??
              (isNoRotate && pageRot !== 0 ? pageRot : 0);
            const stampCwRot = normalizeOrthoDeg(-stampCcw);
            created = {
              id: nextId(),
              type: 'image-stamp',
              pageNumber,
              ...baseRect,
              ...(stampCwRot !== 0 ? { rotation: stampCwRot } : {}),
              text: label,
              style: makeStyle({
                strokeColor:
                  cColor.hex ||
                  apInfo.strokeColor ||
                  apInfo.dominantTextColor ||
                  stampColorForLabel(label),
                strokeWidth: 2,
                borderOpacity: apInfo.strokeOpacity ?? 1,
              }),
              createdAt: baseTime + seq,
            };
          }
        } else if (subtype === 'Widget' && baseRect) {
          const fieldName = getFullQualifiedFieldName(dict);
          const fieldVal = decodePdfTextNormalized(getInheritable(dict, 'V'));
          const defaultVal = decodePdfTextNormalized(getInheritable(dict, 'DV'));
          const tooltipVal = decodePdfTextNormalized(getInheritable(dict, 'TU'));
          const mappingNameVal = decodePdfTextNormalized(getInheritable(dict, 'TM'));
          const ffFlags = getResolvedFieldFlags(dict);

          const mkDict = resolve(dict.get(PDFName.of('MK')));
          let mkBorderHex: string | null = null;
          let mkBgHex: string | null = null;
          let hasExplicitEmptyBorder = false;
          let mkRotCcw: number | undefined;
          let mkCaStr = '';
          if (mkDict instanceof PDFDict) {
            const bcParsed = parsePdfColorArray(mkDict.get(PDFName.of('BC')), resolve);
            if (bcParsed.presence === 'empty') hasExplicitEmptyBorder = true;
            else if (bcParsed.presence === 'color') mkBorderHex = bcParsed.hex;

            const bgParsed = parsePdfColorArray(mkDict.get(PDFName.of('BG')), resolve);
            if (bgParsed.presence === 'color') mkBgHex = bgParsed.hex;

            mkRotCcw = readOptionalNumber(mkDict.get(PDFName.of('R')));
            widgetMkRotCcw = mkRotCcw;
            mkCaStr = decodePdfTextNormalized(mkDict.get(PDFName.of('CA')));
          }

          const bsDict = resolve(dict.get(PDFName.of('BS')));
          let rawBsWidth: number | undefined;
          let parsedFormBorderStyle: FormBorderStyle | undefined;
          if (bsDict instanceof PDFDict) {
            rawBsWidth = readOptionalNumber(bsDict.get(PDFName.of('W')));
            const bsStyleName = readNameStr(bsDict.get(PDFName.of('S')));
            if (bsStyleName === 'S') parsedFormBorderStyle = 'solid';
            else if (bsStyleName === 'D') parsedFormBorderStyle = 'dashed';
            else if (bsStyleName === 'B') parsedFormBorderStyle = 'beveled';
            else if (bsStyleName === 'I') parsedFormBorderStyle = 'inset';
            else if (bsStyleName === 'U') parsedFormBorderStyle = 'underline';
          }
          if (!parsedFormBorderStyle && borderInfo.lineStyle === 'dashed') {
            parsedFormBorderStyle = 'dashed';
          }
          const explicitBsOrBorderWidth =
            rawBsWidth !== undefined ? rawBsWidth : borderInfo.explicitWidth;

          const resolvedStrokeColor = hasExplicitEmptyBorder
            ? 'transparent'
            : mkBorderHex || 'transparent';
          const resolvedFillColor = mkBgHex || 'transparent';
          const resolvedStrokeWidth =
            resolvedStrokeColor === 'transparent'
              ? 0
              : explicitBsOrBorderWidth !== undefined
                ? Math.max(0, explicitBsOrBorderWidth)
                : 1;
          const resolvedFormBorderStyle: FormBorderStyle | undefined =
            resolvedStrokeWidth > 0 ? parsedFormBorderStyle || 'solid' : parsedFormBorderStyle;

          const annotVisibilityFlags = {
            hidden: Boolean(annotFlags & (1 << 1)),
            noPrint: rawAnnotF !== undefined ? !Boolean(annotFlags & (1 << 2)) : false,
            noView: Boolean(annotFlags & (1 << 5)),
            annotLocked: Boolean(annotFlags & (1 << 7)),
            ...(rawAnnotF !== undefined ? { originalAnnotFlags: rawAnnotF } : {}),
          };
          const widgetBorderMeta = {
            ...(resolvedStrokeWidth > 0 || explicitBsOrBorderWidth !== undefined
              ? { borderWidth: resolvedStrokeWidth }
              : {}),
            ...(resolvedFormBorderStyle ? { borderStyle: resolvedFormBorderStyle } : {}),
          };
          const widgetAaMeta = extractWidgetAaMeta(dict);

          if (ft === 'Tx') {
            const maxLenNum = readOptionalNumber(getInheritable(dict, 'MaxLen'));
            const maxLength =
              maxLenNum !== undefined && maxLenNum > 0 ? Math.round(maxLenNum) : undefined;
            const qVal = readOptionalNumber(getInheritable(dict, 'Q')) ?? 0;
            const textAlign: TextAlignment =
              qVal === 1 ? 'center' : qVal === 2 ? 'right' : 'left';

            const rvRaw = getInheritable(dict, 'RV');
            const richTextValue = rvRaw !== undefined ? decodePdfStringOrStream(rvRaw) : '';
            const dsRaw = getInheritable(dict, 'DS');
            const defaultStyle = dsRaw !== undefined ? decodePdfStringOrStream(dsRaw) : '';
            const dsCss = defaultStyle ? parseCssStyleDeclarations(defaultStyle) : {};
            const rvParsed = richTextValue ? parseRichContent(richTextValue, dsCss) : null;

            const widgetCcw =
              mkRotCcw !== undefined
                ? normalizeOrthoDeg(mkRotCcw)
                : apInfo.dominantTextCcwDeg ?? (isNoRotate && pageRot !== 0 ? pageRot : 0);
            const widgetCwRot = normalizeOrthoDeg(-widgetCcw);

            const multiline = Boolean(ffFlags & (1 << 12));
            const formField: FormFieldConfig = {
              shrinkToFit: daStyle.shrinkToFit === true,
              multiline,
              password: Boolean(ffFlags & (1 << 13)),
              readOnly: Boolean(ffFlags & (1 << 0)),
              required: Boolean(ffFlags & (1 << 1)),
              noExport: Boolean(ffFlags & (1 << 2)),
              comb: Boolean(ffFlags & (1 << 24)),
              scrollLongText: !Boolean(ffFlags & (1 << 23)),
              fileSelect: Boolean(ffFlags & (1 << 20)),
              doNotSpellCheck: Boolean(ffFlags & (1 << 22)),
              richText: Boolean(ffFlags & (1 << 25)),
              ...annotVisibilityFlags,
              ...widgetBorderMeta,
              ...widgetAaMeta,
              ...(richTextValue ? { richTextValue, richTextDirty: false } : {}),
              ...(defaultStyle ? { defaultStyle } : {}),
              ...(maxLength !== undefined ? { maxLength } : {}),
              ...(defaultVal ? { defaultValue: defaultVal } : {}),
              ...(tooltipVal ? { tooltip: tooltipVal } : {}),
              ...(mappingNameVal ? { mappingName: mappingNameVal } : {}),
              mappingNameAutoSync: false,
              originalFlags: ffFlags,
              ...(daRaw ? { originalDa: daRaw } : {}),
            };

            const txStyle = makeStyle({
              strokeColor: resolvedStrokeColor,
              fillColor: resolvedFillColor,
              borderOpacity:
                resolvedStrokeColor === 'transparent' || resolvedStrokeWidth === 0 ? 0 : 1,
              fillOpacity: resolvedFillColor === 'transparent' ? 0 : 1,
              strokeWidth: resolvedStrokeWidth,
              lineStyle: resolvedFormBorderStyle === 'dashed' ? 'dashed' : 'solid',
              fontSize:
                daStyle.shrinkToFit === true
                  ? 0
                  : daStyle.fontSize || dsCss.fontSize || apInfo.dominantTextFontSizePt || 11,
              fontFamily:
                daStyle.fontFamily ||
                dsCss.fontFamily ||
                apInfo.dominantFontFamily ||
                STANDARD_PDF_FONT_HELVETICA,
              fontWeight:
                daStyle.fontWeight || dsCss.fontWeight || apInfo.dominantFontWeight || 'normal',
              fontStyle:
                daStyle.fontStyle || dsCss.fontStyle || apInfo.dominantFontStyle || 'normal',
              textColor:
                daStyle.textColor || dsCss.textColor || apInfo.dominantTextColor || '#0F172A',
              textAlign: rvParsed?.textAlign || dsCss.textAlign || textAlign,
              verticalAlign: multiline ? 'top' : 'middle',
            });

            let resolvedTxText = fieldVal || defaultVal || '';
            let resolvedTxRuns: RichTextRun[] | undefined;
            if (rvParsed && rvParsed.runs.length > 0) {
              const normalizedRvRuns = normalizeRuns(rvParsed.runs, txStyle);
              const rvPlain = runsToPlainText(normalizedRvRuns);
              if (rvPlain) {
                resolvedTxText = rvPlain;
              }
              if (hasAnyRunStyleOverride(normalizedRvRuns)) {
                resolvedTxRuns = normalizedRvRuns;
              }
            }

            created = {
              id: nextId(),
              type: 'form-textfield',
              pageNumber,
              ...baseRect,
              ...(widgetCwRot !== 0 ? { rotation: widgetCwRot } : {}),
              fieldName: fieldName || `Field_${seq}`,
              text: resolvedTxText,
              ...(resolvedTxRuns ? { runs: resolvedTxRuns } : {}),
              textAlign: txStyle.textAlign || textAlign,
              formField,
              style: txStyle,
              createdAt: baseTime + seq,
            };
          } else if (ft === 'Btn') {
            const isPushbutton = Boolean(ffFlags & (1 << 16));
            if (isPushbutton) {
              // Safely ingest ONLY pushbuttons with no custom icon (/MK /I) and empty or supported standard action
              const inspectedBtn = inspectManagedPdfPushbutton(dict, pdfDoc, pages);
              if (inspectedBtn.managed) {
                const qVal = readOptionalNumber(getInheritable(dict, 'Q')) ?? 1;
                const textAlign: TextAlignment =
                  qVal === 0 ? 'left' : qVal === 2 ? 'right' : 'center';
                const widgetCcw =
                  mkRotCcw !== undefined
                    ? normalizeOrthoDeg(mkRotCcw)
                    : apInfo.dominantTextCcwDeg ?? (isNoRotate && pageRot !== 0 ? pageRot : 0);
                const widgetCwRot = normalizeOrthoDeg(-widgetCcw);

                const formField: FormFieldConfig = {
                  shrinkToFit: daStyle.shrinkToFit === true,
                  readOnly: Boolean(ffFlags & (1 << 0)),
                  required: Boolean(ffFlags & (1 << 1)),
                  noExport: Boolean(ffFlags & (1 << 2)),
                  ...annotVisibilityFlags,
                  ...widgetBorderMeta,
                  ...widgetAaMeta,
                  buttonCaption: mkCaStr || fieldVal || '',
                  buttonActionType: inspectedBtn.actionType,
                  ...(inspectedBtn.url !== undefined ? { buttonActionUrl: inspectedBtn.url } : {}),
                  ...(inspectedBtn.page !== undefined ? { buttonActionPage: inspectedBtn.page } : {}),
                  ...(inspectedBtn.resetFields ? { buttonResetFields: inspectedBtn.resetFields } : {}),
                  ...(inspectedBtn.resetExclude ? { buttonResetExclude: true } : {}),
                  ...(tooltipVal ? { tooltip: tooltipVal } : {}),
                  ...(mappingNameVal ? { mappingName: mappingNameVal } : {}),
                  mappingNameAutoSync: false,
                  originalFlags: ffFlags,
                  ...(daRaw ? { originalDa: daRaw } : {}),
                };

                created = {
                  id: nextId(),
                  type: 'form-button',
                  pageNumber,
                  ...baseRect,
                  ...(widgetCwRot !== 0 ? { rotation: widgetCwRot } : {}),
                  fieldName: fieldName || `Button_${seq}`,
                  textAlign,
                  formField,
                  style: makeStyle({
                    strokeColor: resolvedStrokeColor,
                    fillColor: resolvedFillColor,
                    borderOpacity:
                      resolvedStrokeColor === 'transparent' || resolvedStrokeWidth === 0 ? 0 : 1,
                    fillOpacity: resolvedFillColor === 'transparent' ? 0 : 1,
                    strokeWidth: resolvedStrokeWidth,
                    lineStyle: resolvedFormBorderStyle === 'dashed' ? 'dashed' : 'solid',
                    fontSize:
                      daStyle.shrinkToFit === true
                        ? 0
                        : daStyle.fontSize || apInfo.dominantTextFontSizePt || 11,
                    fontFamily:
                      daStyle.fontFamily || apInfo.dominantFontFamily || STANDARD_PDF_FONT_HELVETICA,
                    fontWeight: daStyle.fontWeight || apInfo.dominantFontWeight || 'normal',
                    fontStyle: daStyle.fontStyle || apInfo.dominantFontStyle || 'normal',
                    textColor: daStyle.textColor || apInfo.dominantTextColor || '#0F172A',
                    textAlign,
                    verticalAlign: 'middle',
                  }),
                  createdAt: baseTime + seq,
                };
              } else {
                if (widgetHasJavaScriptAction(dict)) {
                  hasCustomFormJs = true;
                }
                warnings.push({
                  page: pageNumber,
                  subtype,
                  category: 'preserved-native',
                  detail: 'Unmanaged pushbutton /Widget (custom icon or unsupported action) preserved natively in /Annots',
                });
                preservedWarningRecorded = true;
              }
            } else {
              const isRadio = Boolean(ffFlags & (1 << 15));

              // Extract real on-state exportValue from /AP /N keys (first key !== 'Off')
              let exportValue = '';
              const apDict = resolve(dict.get(PDFName.of('AP')));
              if (apDict instanceof PDFDict) {
                const nObj = resolve(apDict.get(PDFName.of('N')));
                if (nObj instanceof PDFDict) {
                  for (const [kName] of nObj.entries()) {
                    const keyStr = readNameStr(kName);
                    if (keyStr && keyStr !== 'Off') {
                      exportValue = keyStr;
                      break;
                    }
                  }
                }
              }
              if (!exportValue) {
                exportValue = isRadio ? `Option_${seq}` : 'Yes';
              }

              const asVal = readNameStr(dict.get(PDFName.of('AS')));
              const vStr = readNameStr(getInheritable(dict, 'V')) || fieldVal;
              const dvStr = readNameStr(getInheritable(dict, 'DV')) || defaultVal;

              const checked = Boolean(
                (asVal && (asVal === exportValue || asVal !== 'Off')) ||
                  (!asVal &&
                    vStr &&
                    (vStr === exportValue || (!isRadio && (vStr === 'Yes' || vStr !== 'Off'))))
              );
              const defaultChecked = Boolean(
                dvStr && (dvStr === exportValue || (!isRadio && dvStr !== 'Off'))
              );

              let markStyle: FormCheckMarkStyle = isRadio ? 'circle' : 'check';
              if (mkCaStr) {
                const caChar = mkCaStr.trim();
                if (caChar === '4') markStyle = 'check';
                else if (caChar === '8' || caChar === '5') markStyle = 'cross';
                else if (caChar === 'l') markStyle = 'circle';
                else if (caChar === 'n') markStyle = 'square';
                else if (caChar === 'u') markStyle = 'diamond';
                else if (caChar === 'H') markStyle = 'star';
              }

              const formField: FormFieldConfig = {
                readOnly: Boolean(ffFlags & (1 << 0)),
                required: Boolean(ffFlags & (1 << 1)),
                noExport: Boolean(ffFlags & (1 << 2)),
                ...annotVisibilityFlags,
                ...widgetBorderMeta,
                ...widgetAaMeta,
                ...(isRadio
                  ? {
                      noToggleToOff: Boolean(ffFlags & (1 << 14)),
                      radiosInUnison: Boolean(ffFlags & (1 << 25)),
                    }
                  : {}),
                checked,
                defaultChecked,
                exportValue,
                markStyle,
                ...(tooltipVal ? { tooltip: tooltipVal } : {}),
                ...(mappingNameVal ? { mappingName: mappingNameVal } : {}),
                mappingNameAutoSync: false,
                originalFlags: ffFlags,
                ...(daRaw ? { originalDa: daRaw } : {}),
              };

              created = {
                id: nextId(),
                type: isRadio ? 'form-radio' : 'form-checkbox',
                pageNumber,
                ...baseRect,
                fieldName: fieldName || (isRadio ? `RadioGroup_1` : `Checkbox_${seq}`),
                formField,
                style: makeStyle({
                  strokeColor: resolvedStrokeColor,
                  fillColor: resolvedFillColor,
                  borderOpacity:
                    resolvedStrokeColor === 'transparent' || resolvedStrokeWidth === 0 ? 0 : 1,
                  fillOpacity: resolvedFillColor === 'transparent' ? 0 : 1,
                  strokeWidth: resolvedStrokeWidth,
                  lineStyle: resolvedFormBorderStyle === 'dashed' ? 'dashed' : 'solid',
                  textColor: daStyle.textColor || apInfo.dominantTextColor || '#0F172A',
                }),
                createdAt: baseTime + seq,
              };
            }
          } else if (ft === 'Ch') {
            // PDF Choice fields: Combo (bit 18 -> 1 << 17) = Dropdown, otherwise List Box
            const isCombo = Boolean(ffFlags & (1 << 17));
            const allowCustomText = isCombo && Boolean(ffFlags & (1 << 18));
            const multiSelect = !isCombo && Boolean(ffFlags & (1 << 21));
            const qVal = readOptionalNumber(getInheritable(dict, 'Q')) ?? 0;
            const textAlign: TextAlignment =
              qVal === 1 ? 'center' : qVal === 2 ? 'right' : 'left';

            const options: FormChoiceOption[] = [];
            const optObj = resolve(getInheritable(dict, 'Opt'));
            if (optObj instanceof PDFArray) {
              for (let oi = 0; oi < optObj.size(); oi++) {
                const rawItem = resolve(optObj.get(oi));
                if (rawItem instanceof PDFArray && rawItem.size() >= 2) {
                  const rawExp = resolve(rawItem.get(0));
                  const rawLbl = resolve(rawItem.get(1));
                  const expVal = decodePdfTextNormalized(rawExp) || readNameStr(rawExp);
                  const lblVal =
                    decodePdfTextNormalized(rawLbl) || readNameStr(rawLbl) || expVal;
                  options.push({
                    label: lblVal,
                    ...(expVal !== undefined ? { exportValue: expVal } : {}),
                  });
                } else {
                  const lblVal = decodePdfTextNormalized(rawItem) || readNameStr(rawItem);
                  options.push({ label: lblVal });
                }
              }
            }

            const parseChoiceValueArray = (rawValObj: unknown): string[] => {
              const resolvedVal = resolve(rawValObj as any);
              if (resolvedVal instanceof PDFArray) {
                const out: string[] = [];
                for (let vi = 0; vi < resolvedVal.size(); vi++) {
                  const elem = resolve(resolvedVal.get(vi));
                  const s = decodePdfTextNormalized(elem) || readNameStr(elem);
                  if (s) out.push(s);
                }
                return out;
              }
              const single = decodePdfTextNormalized(resolvedVal) || readNameStr(resolvedVal);
              return single ? [single] : [];
            };

            const vArr = parseChoiceValueArray(getInheritable(dict, 'V'));
            const dvArr = parseChoiceValueArray(getInheritable(dict, 'DV'));
            const initialValues = vArr.length > 0 ? vArr : dvArr;
            const primaryText = initialValues[0] || '';

            const widgetCcw =
              mkRotCcw !== undefined
                ? normalizeOrthoDeg(mkRotCcw)
                : apInfo.dominantTextCcwDeg ?? (isNoRotate && pageRot !== 0 ? pageRot : 0);
            const widgetCwRot = normalizeOrthoDeg(-widgetCcw);

            const tiNum = !isCombo
              ? readOptionalNumber(getInheritable(dict, 'TI'))
              : undefined;
            const listTopIndex =
              tiNum !== undefined && Number.isFinite(tiNum) && tiNum >= 0
                ? Math.floor(tiNum)
                : undefined;
            const rawIndices = !isCombo
              ? readNumArray(getInheritable(dict, 'I'))
                  .map((n) => Math.floor(n))
                  .filter((n) => Number.isFinite(n) && n >= 0)
              : [];

            const formField: FormFieldConfig = {
              shrinkToFit: daStyle.shrinkToFit === true,
              readOnly: Boolean(ffFlags & (1 << 0)),
              required: Boolean(ffFlags & (1 << 1)),
              noExport: Boolean(ffFlags & (1 << 2)),
              sortOptions: Boolean(ffFlags & (1 << 19)),
              commitOnSelChange: Boolean(ffFlags & (1 << 26)),
              ...annotVisibilityFlags,
              ...widgetBorderMeta,
              ...widgetAaMeta,
              options,
              ...(isCombo
                ? {
                    allowCustomText,
                    doNotSpellCheck: Boolean(ffFlags & (1 << 22)),
                  }
                : {
                    multiSelect,
                    ...(listTopIndex !== undefined ? { listTopIndex } : {}),
                    ...(rawIndices.length > 0 ? { selectedIndices: rawIndices } : {}),
                  }),
              ...(multiSelect
                ? {
                    selectedValues: initialValues,
                    ...(dvArr.length > 0 ? { defaultSelectedValues: dvArr } : {}),
                  }
                : {}),
              ...(dvArr[0] ? { defaultValue: dvArr[0] } : {}),
              ...(tooltipVal ? { tooltip: tooltipVal } : {}),
              ...(mappingNameVal ? { mappingName: mappingNameVal } : {}),
              mappingNameAutoSync: false,
              originalFlags: ffFlags,
              ...(daRaw ? { originalDa: daRaw } : {}),
            };

            created = {
              id: nextId(),
              type: isCombo ? 'form-dropdown' : 'form-listbox',
              pageNumber,
              ...baseRect,
              ...(widgetCwRot !== 0 ? { rotation: widgetCwRot } : {}),
              fieldName: fieldName || (isCombo ? `Dropdown_${seq}` : `ListBox_${seq}`),
              text: primaryText,
              textAlign,
              formField,
              style: makeStyle({
                strokeColor: resolvedStrokeColor,
                fillColor: resolvedFillColor,
                borderOpacity:
                  resolvedStrokeColor === 'transparent' || resolvedStrokeWidth === 0 ? 0 : 1,
                fillOpacity: resolvedFillColor === 'transparent' ? 0 : 1,
                strokeWidth: resolvedStrokeWidth,
                lineStyle: resolvedFormBorderStyle === 'dashed' ? 'dashed' : 'solid',
                fontSize:
                  daStyle.shrinkToFit === true
                    ? 0
                    : daStyle.fontSize || apInfo.dominantTextFontSizePt || 11,
                fontFamily:
                  daStyle.fontFamily || apInfo.dominantFontFamily || STANDARD_PDF_FONT_HELVETICA,
                fontWeight: daStyle.fontWeight || apInfo.dominantFontWeight || 'normal',
                fontStyle: daStyle.fontStyle || apInfo.dominantFontStyle || 'normal',
                textColor: daStyle.textColor || apInfo.dominantTextColor || '#0F172A',
                textAlign,
                verticalAlign: isCombo ? 'middle' : 'top',
              }),
              createdAt: baseTime + seq,
            };
          } else if (ft === 'Sig') {
            const rawSigV = getInheritable(dict, 'V') ?? dict.get(PDFName.of('V'));
            const resolvedSigV = rawSigV !== undefined ? resolve(rawSigV) : undefined;
            const isSigned =
              resolvedSigV !== undefined && resolvedSigV !== PDFNull;
            const widgetCcw =
              mkRotCcw !== undefined
                ? normalizeOrthoDeg(mkRotCcw)
                : isNoRotate && pageRot !== 0
                ? pageRot
                : 0;
            const widgetCwRot = normalizeOrthoDeg(-widgetCcw);

            const formField: FormFieldConfig = {
              readOnly: isSigned ? true : Boolean(ffFlags & (1 << 0)),
              ...(isSigned ? { isSigned: true } : {}),
              required: Boolean(ffFlags & (1 << 1)),
              noExport: Boolean(ffFlags & (1 << 2)),
              ...annotVisibilityFlags,
              ...widgetBorderMeta,
              ...widgetAaMeta,
              ...(tooltipVal ? { tooltip: tooltipVal } : {}),
              ...(mappingNameVal ? { mappingName: mappingNameVal, mappingNameAutoSync: false } : {}),
            };

            created = {
              id: nextId(),
              type: 'form-signature',
              pageNumber,
              ...baseRect,
              ...(widgetCwRot !== 0 ? { rotation: widgetCwRot } : {}),
              fieldName: fieldName || `Signature_${seq}`,
              formField,
              style: makeStyle({
                strokeColor: resolvedStrokeColor,
                fillColor: resolvedFillColor,
                borderOpacity:
                  resolvedStrokeColor === 'transparent' || resolvedStrokeWidth === 0 ? 0 : 1,
                fillOpacity: resolvedFillColor === 'transparent' ? 0 : 1,
                strokeWidth: resolvedStrokeWidth,
                lineStyle: resolvedFormBorderStyle === 'dashed' ? 'dashed' : 'solid',
                ...(resolvedFormBorderStyle ? { formBorderStyle: resolvedFormBorderStyle } : {}),
              }),
              createdAt: baseTime + seq,
            };

            if (isSigned) {
              // Preserve already-signed digital signature widgets untouched in the base PDF
              // so their existing visible signature appearance and cryptographic /V dictionary remain intact.
              hasRemainingSigWidget = true;
              preserveRawWidgetEntry = true;
            }
          } else {
            warnings.push({
              page: pageNumber,
              subtype,
              category: 'preserved-native',
              detail: `Unsupported /Widget field type ${ft ? `/FT /${ft}` : '(missing /FT)'} preserved natively in /Annots`,
            });
            preservedWarningRecorded = true;
          }
        }

        if (created) {
          // Final bounds check & clamp against actual CropBox/MediaBox dimensions before page rotation
          let keepCreated = true;
          if (
            created.type === 'line' ||
            created.type === 'arrow' ||
            created.type === 'distance'
          ) {
            const sx = clamp01(created.x);
            const sy = clamp01(created.y);
            const ex = clamp01(created.x2 ?? created.x + created.width);
            const ey = clamp01(created.y2 ?? created.y + created.height);
            const dxPt = Math.abs((ex - sx) * bw);
            const dyPt = Math.abs((ey - sy) * bh);
            if (dxPt < 2 && dyPt < 2) {
              keepCreated = false;
            } else {
              const minNX = Math.min(sx, ex);
              const minNY = Math.min(sy, ey);
              created = {
                ...created,
                x: sx,
                y: sy,
                x2: ex,
                y2: ey,
                width: Math.min(1 - minNX, Math.abs(ex - sx)),
                height: Math.min(1 - minNY, Math.abs(ey - sy)),
              };
            }
          } else {
            const clampedMain = clampPtBoxToNorm(
              created.x * bw,
              created.y * bh,
              created.width * bw,
              created.height * bh
            );
            if (!clampedMain) {
              keepCreated = false;
            } else {
              const clampedSubRects = created.rects
                ?.map((r) =>
                  clampPtBoxToNorm(r.x * bw, r.y * bh, r.width * bw, r.height * bh)
                )
                .filter(
                  (r): r is { x: number; y: number; width: number; height: number } =>
                    r !== null
                );
              created = {
                ...created,
                ...clampedMain,
                ...(created.rects
                  ? { rects: clampedSubRects?.length ? clampedSubRects : [clampedMain] }
                  : {}),
                ...(created.pointerX !== undefined
                  ? { pointerX: clamp01(created.pointerX) }
                  : {}),
                ...(created.pointerY !== undefined
                  ? { pointerY: clamp01(created.pointerY) }
                  : {}),
              };
            }
          }

          if (keepCreated) {
            const rotatedAnnot =
              pageRot !== 0
                ? rotateAnnotationsForPages([created], [pageNumber], pageRot)[0]
                : created;
            // Ensure imported typewriter boxes fit their full text + caret buffer in the final displayed frame
            let finalAnnot =
              rotatedAnnot.type === 'typewriter'
                ? fitImportedTypewriterBox(rotatedAnnot, displayedW, displayedH)
                : rotatedAnnot;
            if (pageTabMode === 'manual' && isFormFieldType(finalAnnot.type)) {
              manualTabSeq++;
              finalAnnot = {
                ...finalAnnot,
                formField: {
                  ...(finalAnnot.formField || {}),
                  tabOrderIndex: manualTabSeq,
                },
              };
            }
            ingested.push(finalAnnot);

            // Check ingested annotation dictionary for high-value PDF properties HezPDF doesn't model yet
            const ocVal = resolve(dict.get(PDFName.of('OC')));
            if (ocVal !== undefined && ocVal !== PDFNull) {
              warnings.push({
                page: pageNumber,
                subtype,
                category: 'dropped-property',
                detail: 'Dropped /OC (optional content / layer visibility)',
              });
            }
            const irtVal = resolve(dict.get(PDFName.of('IRT')));
            if (irtVal !== undefined && irtVal !== PDFNull) {
              warnings.push({
                page: pageNumber,
                subtype,
                category: 'dropped-property',
                detail: 'Dropped /IRT (in-reply-to threaded comment link)',
              });
            }
            if (subtype !== 'Widget') {
              const aVal = resolve(dict.get(PDFName.of('A')));
              if (aVal !== undefined && aVal !== PDFNull) {
                warnings.push({
                  page: pageNumber,
                  subtype,
                  category: 'dropped-property',
                  detail: 'Dropped /A (attached annotation action)',
                });
              }
              const aaVal = resolve(dict.get(PDFName.of('AA')));
              if (aaVal !== undefined && aaVal !== PDFNull) {
                warnings.push({
                  page: pageNumber,
                  subtype,
                  category: 'dropped-property',
                  detail: 'Dropped /AA (attached additional actions)',
                });
              }
            } else if (created.type !== 'form-button') {
              const aVal = resolve(dict.get(PDFName.of('A')));
              if (aVal !== undefined && aVal !== PDFNull) {
                warnings.push({
                  page: pageNumber,
                  subtype,
                  category: 'dropped-property',
                  detail: 'Dropped /A (attached widget action)',
                });
              }
            }
            const unsupportedBms = findUnsupportedPdfBlendModeNames(dict, resolve);
            if (unsupportedBms.length > 0) {
              warnings.push({
                page: pageNumber,
                subtype,
                category: 'dropped-property',
                detail: `Unsupported /BM blend mode(s) not in PdfBlendMode: ${unsupportedBms.map((b) => `/${b}`).join(', ')}`,
              });
            }
            if (
              rdNums.length >= 4 &&
              rdNums.some((n) => Math.abs(n) > 1e-3) &&
              subtype !== 'FreeText' &&
              subtype !== 'Square' &&
              subtype !== 'Circle'
            ) {
              warnings.push({
                page: pageNumber,
                subtype,
                category: 'dropped-property',
                detail: 'Dropped /RD (rectangle differences/insets)',
              });
            }
            const rawAnnotRot =
              readOptionalNumber(dict.get(PDFName.of('Rotate'))) ??
              readOptionalNumber(dict.get(PDFName.of('Rotation')));
            if (isNonOrthogonalAngle(rawAnnotRot)) {
              warnings.push({
                page: pageNumber,
                subtype,
                category: 'dropped-property',
                detail: `Non-orthogonal /Rotate (${Math.round(rawAnnotRot! * 10) / 10}°) snapped to 90° increment`,
              });
            } else if (subtype === 'Widget' && isNonOrthogonalAngle(widgetMkRotCcw)) {
              warnings.push({
                page: pageNumber,
                subtype,
                category: 'dropped-property',
                detail: `Non-orthogonal /MK /R (${Math.round(widgetMkRotCcw! * 10) / 10}°) snapped to 90° increment`,
              });
            }

            if (preserveRawWidgetEntry) {
              remainingRefs.push(rawEntry);
            } else {
              pageModified = true;
              if (subtype === 'Widget') {
                strippedWidgetDicts.add(dict);
                if (rawEntry instanceof PDFRef) {
                  strippedWidgetRefs.add(rawEntry);
                }
              }
            }
          } else {
            if (preserveRawWidgetEntry) {
              remainingRefs.push(rawEntry);
            } else {
              pageModified = true;
              if (subtype === 'Widget') {
                strippedWidgetDicts.add(dict);
                if (rawEntry instanceof PDFRef) {
                  strippedWidgetRefs.add(rawEntry);
                }
              }
            }
          }
        } else {
          remainingRefs.push(rawEntry);
          if (!preservedWarningRecorded) {
            warnings.push({
              page: pageNumber,
              subtype,
              category: 'preserved-native',
              detail: `Unconverted /${subtype} annotation preserved natively in /Annots`,
            });
          }
        }
      }

      if (pageModified) {
        modifiedPdf = true;
        if (remainingRefs.length === 0) {
          page.node.delete(PDFName.of('Annots'));
        } else {
          const nextArr = pdfDoc.context.obj(remainingRefs);
          page.node.set(PDFName.of('Annots'), nextArr);
        }
      }
    }

    emitIngestWarningsSummary(warnings);

    if (!modifiedPdf) {
      return {
        cleanedBytes: pdfBytes,
        ingestedAnnotations: ingested,
        hasXfaForm,
        pageTabOrders,
        ...(calculationOrder.length > 0 ? { calculationOrder } : {}),
        ...(hasCustomFormJs ? { hasCustomFormJs: true } : {}),
      };
    }

    if (acroForm instanceof PDFDict) {
      let remainingFieldsCount: number | null = null;

      if (strippedWidgetDicts.size > 0 || strippedWidgetRefs.size > 0) {
        const isStrippedEntry = (rawItem: unknown, resolvedItem: unknown): boolean =>
          (rawItem instanceof PDFRef && strippedWidgetRefs.has(rawItem)) ||
          (resolvedItem instanceof PDFDict && strippedWidgetDicts.has(resolvedItem));

        const isSignedSigField = (node: PDFDict, inheritedFt?: string): boolean => {
          const ftHere = readNameStr(node.get(PDFName.of('FT'))) || inheritedFt;
          if (ftHere !== 'Sig') return false;
          const rawV = node.get(PDFName.of('V'));
          const resolvedV = rawV !== undefined ? resolve(rawV) : undefined;
          return resolvedV !== undefined && resolvedV !== PDFNull;
        };

        const pruneFieldArray = (
          arr: PDFArray,
          inheritedFt: string | undefined,
          ancestors: Set<PDFDict>
        ): Array<ReturnType<PDFArray['get']>> => {
          const kept: Array<ReturnType<PDFArray['get']>> = [];
          for (let i = 0; i < arr.size(); i++) {
            const rawItem = arr.get(i);
            const resolvedItem = resolve(rawItem);
            if (isStrippedEntry(rawItem, resolvedItem)) {
              continue;
            }
            if (resolvedItem instanceof PDFDict) {
              if (ancestors.has(resolvedItem)) {
                kept.push(rawItem);
                continue;
              }
              const ftHere = readNameStr(resolvedItem.get(PDFName.of('FT'))) || inheritedFt;
              const kidsRaw = resolve(resolvedItem.get(PDFName.of('Kids')));
              if (kidsRaw instanceof PDFArray) {
                ancestors.add(resolvedItem);
                const nextKids = pruneFieldArray(kidsRaw, ftHere, ancestors);
                ancestors.delete(resolvedItem);
                if (nextKids.length === 0) {
                  if (isSignedSigField(resolvedItem, ftHere)) {
                    resolvedItem.delete(PDFName.of('Kids'));
                    kept.push(rawItem);
                  }
                  continue;
                }
                if (nextKids.length !== kidsRaw.size()) {
                  resolvedItem.set(PDFName.of('Kids'), pdfDoc.context.obj(nextKids));
                }
              }
            }
            kept.push(rawItem);
          }
          return kept;
        };

        const fieldsArrToPrune = resolve(acroForm.get(PDFName.of('Fields')));
        if (fieldsArrToPrune instanceof PDFArray) {
          const nextFields = pruneFieldArray(fieldsArrToPrune, undefined, new Set<PDFDict>());
          remainingFieldsCount = nextFields.length;
          acroForm.set(PDFName.of('Fields'), pdfDoc.context.obj(nextFields));
        } else {
          remainingFieldsCount = 0;
        }

        const coArrToPrune = resolve(acroForm.get(PDFName.of('CO')));
        if (coArrToPrune instanceof PDFArray) {
          const nextCo: Array<ReturnType<PDFArray['get']>> = [];
          for (let i = 0; i < coArrToPrune.size(); i++) {
            const rawCo = coArrToPrune.get(i);
            const resolvedCo = resolve(rawCo);
            if (isStrippedEntry(rawCo, resolvedCo)) continue;
            if (resolvedCo instanceof PDFDict) {
              const coKids = resolve(resolvedCo.get(PDFName.of('Kids')));
              if (coKids instanceof PDFArray && coKids.size() === 0) continue;
            }
            nextCo.push(rawCo);
          }
          if (nextCo.length === 0) {
            acroForm.delete(PDFName.of('CO'));
          } else if (nextCo.length !== coArrToPrune.size()) {
            acroForm.set(PDFName.of('CO'), pdfDoc.context.obj(nextCo));
          }
        }

        acroForm.delete(PDFName.of('NeedAppearances'));
      }

      let hasSigFieldInAcroForm = hasRemainingSigWidget;
      if (!hasSigFieldInAcroForm) {
        const visitedSigScan = new Set<PDFDict>();
        const scanArrayForSig = (arr: PDFArray, inheritedFt?: string): boolean => {
          for (let i = 0; i < arr.size(); i++) {
            const obj = resolve(arr.get(i));
            if (!(obj instanceof PDFDict) || visitedSigScan.has(obj)) continue;
            visitedSigScan.add(obj);
            const ftHere = readNameStr(obj.get(PDFName.of('FT'))) || inheritedFt;
            if (ftHere === 'Sig') {
              const rawV = obj.get(PDFName.of('V'));
              const resolvedV = rawV !== undefined ? resolve(rawV) : undefined;
              if (resolvedV !== undefined && resolvedV !== PDFNull) {
                return true;
              }
            }
            const kids = resolve(obj.get(PDFName.of('Kids')));
            if (kids instanceof PDFArray && scanArrayForSig(kids, ftHere)) {
              return true;
            }
          }
          return false;
        };
        const fieldsArr = resolve(acroForm.get(PDFName.of('Fields')));
        if (fieldsArr instanceof PDFArray) {
          hasSigFieldInAcroForm = scanArrayForSig(fieldsArr);
        }
      }
      if (!hasSigFieldInAcroForm) {
        acroForm.delete(PDFName.of('SigFlags'));
      }
      if (remainingFieldsCount === 0 && !hasSigFieldInAcroForm) {
        pdfDoc.catalog.delete(PDFName.of('AcroForm'));
      }
    }

    const cleanedBytes = await pdfDoc.save({
      useObjectStreams: false,
      updateFieldAppearances: false,
    });
    return {
      cleanedBytes,
      ingestedAnnotations: ingested,
      hasXfaForm,
      pageTabOrders,
      ...(calculationOrder.length > 0 ? { calculationOrder } : {}),
      ...(hasCustomFormJs ? { hasCustomFormJs: true } : {}),
    };
  } catch {
    return {
      cleanedBytes: pdfBytes,
      ingestedAnnotations: [],
      hasXfaForm: false,
      pageTabOrders: {},
    };
  }
}
