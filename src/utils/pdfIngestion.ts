import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
} from 'pdf-lib';
import { AnnotationStyle, FormFieldConfig, PdfAnnotation, TextAlignment } from '../types/pdf';
import { rotateAnnotationsForPages } from './pdfOperations';
import {
  STANDARD_PDF_FONT_COURIER,
  STANDARD_PDF_FONT_HELVETICA,
  STANDARD_PDF_FONT_TIMES,
} from './styleCapabilities';

function normalizeDeg(deg: number): 0 | 90 | 180 | 270 {
  const m = (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
  if (m === 90 || m === 180 || m === 270) return m;
  return 0;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function toHexByte(n: number): string {
  const clamped = Math.max(0, Math.min(255, Math.round(n * 255)));
  return clamped.toString(16).padStart(2, '0');
}

function rgbArrayToHex(nums: number[]): string | null {
  if (nums.length === 1) {
    const g = toHexByte(nums[0]);
    return `#${g}${g}${g}`.toUpperCase();
  }
  if (nums.length === 3) {
    return `#${toHexByte(nums[0])}${toHexByte(nums[1])}${toHexByte(nums[2])}`.toUpperCase();
  }
  if (nums.length === 4) {
    // CMYK -> RGB approximation
    const [c, m, y, k] = nums;
    const r = (1 - c) * (1 - k);
    const g = (1 - m) * (1 - k);
    const b = (1 - y) * (1 - k);
    return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`.toUpperCase();
  }
  return null;
}

function decodePdfText(obj: unknown): string {
  if (obj instanceof PDFString || obj instanceof PDFHexString) {
    return obj.decodeText();
  }
  if (obj instanceof PDFName) {
    return obj.decodeText();
  }
  return '';
}

function parseDefaultAppearance(da: string): {
  fontSize?: number;
  shrinkToFit?: boolean;
  textColor?: string;
  fontFamily?: string;
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic';
} {
  const result: {
    fontSize?: number;
    shrinkToFit?: boolean;
    textColor?: string;
    fontFamily?: string;
    fontWeight?: 'normal' | 'bold';
    fontStyle?: 'normal' | 'italic';
  } = {};
  if (!da) return result;

  const fontMatch = da.match(/\/(\S+)\s+([\d.]+)\s+Tf/);
  if (fontMatch) {
    const fontAlias = fontMatch[1].toLowerCase();
    if (fontAlias.includes('ti') || fontAlias.includes('times') || fontAlias.includes('serif')) {
      if (!fontAlias.includes('sans')) result.fontFamily = STANDARD_PDF_FONT_TIMES;
    } else if (fontAlias.includes('co') || fontAlias.includes('cour') || fontAlias.includes('mono')) {
      result.fontFamily = STANDARD_PDF_FONT_COURIER;
    } else if (fontAlias.includes('he') || fontAlias.includes('helv')) {
      result.fontFamily = STANDARD_PDF_FONT_HELVETICA;
    }
    if (
      fontAlias.includes('bold') ||
      fontAlias.endsWith('bo') ||
      fontAlias.endsWith('bd') ||
      fontAlias.endsWith('bi')
    ) {
      result.fontWeight = 'bold';
    }
    if (
      fontAlias.includes('italic') ||
      fontAlias.includes('oblique') ||
      fontAlias.endsWith('it') ||
      fontAlias.endsWith('ob') ||
      fontAlias.endsWith('bi') ||
      fontAlias.endsWith('bo')
    ) {
      if (fontAlias.includes('it') || fontAlias.includes('ob') || fontAlias.endsWith('bi')) {
        result.fontStyle = 'italic';
      }
    }

    const sz = parseFloat(fontMatch[2]);
    if (Number.isFinite(sz)) {
      if (sz === 0) {
        result.shrinkToFit = true;
      } else if (sz >= 4 && sz <= 144) {
        result.fontSize = Math.round(sz * 10) / 10;
      }
    }
  }

  const rgbMatch = da.match(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg/);
  if (rgbMatch) {
    const hex = rgbArrayToHex([
      parseFloat(rgbMatch[1]),
      parseFloat(rgbMatch[2]),
      parseFloat(rgbMatch[3]),
    ]);
    if (hex) result.textColor = hex;
  } else {
    const grayMatch = da.match(/([\d.]+)\s+g\b/);
    if (grayMatch) {
      const hex = rgbArrayToHex([parseFloat(grayMatch[1])]);
      if (hex) result.textColor = hex;
    }
  }
  return result;
}

function stampColorForLabel(label: string): string {
  const lower = label.toLowerCase();
  if (lower.includes('approv') || lower.includes('accept')) return '#16A34A';
  if (lower.includes('review') || lower.includes('final')) return '#2563EB';
  if (lower.includes('conf') || lower.includes('secret') || lower.includes('reject') || lower.includes('void')) {
    return '#DC2626';
  }
  if (lower.includes('draft')) return '#D97706';
  return '#DC2626';
}

export interface PdfIngestionResult {
  cleanedBytes: Uint8Array;
  ingestedAnnotations: PdfAnnotation[];
}

/**
 * Inspects every page's `/Annots` dictionary in a PDF file and converts standard
 * PDF annotation subtypes (FreeText, Text, Square, Circle, Line/Arrow/Dimension,
 * Highlight, Underline/StrikeOut, Ink, Stamp, Polygon/PolyLine, Widget fields/signatures)
 * into interactive, editable PdfAnnotation objects, stripping ingested entries from the
 * working PDF so they neither duplicate nor stick as static graphics on export.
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
      let depth = 0;
      while (curr && depth < 4) {
        const direct = resolve(curr.get(PDFName.of(key)));
        if (direct !== undefined) return direct;
        const parent = resolve(curr.get(PDFName.of('Parent')));
        curr = parent instanceof PDFDict ? parent : undefined;
        depth++;
      }
      return undefined;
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
        return resolved.decodeText().replace(/^\//, '');
      }
      return decodePdfText(resolved);
    };

    pages.forEach((page, pIdx) => {
      const pageNumber = pIdx + 1;
      const annotsRaw = resolve(page.node.get(PDFName.of('Annots')));
      if (!(annotsRaw instanceof PDFArray) || annotsRaw.size() === 0) return;

      const mediaBox = page.getMediaBox();
      const cropBox = page.getCropBox();
      const box =
        cropBox && cropBox.width > 0 && cropBox.height > 0 ? cropBox : mediaBox;
      const bw = Math.max(1, box.width);
      const bh = Math.max(1, box.height);
      const bx = box.x;
      const by = box.y;
      const pageRot = normalizeDeg(page.getRotation().angle);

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
        if (!subtype || subtype === 'Link' || subtype === 'Popup' || subtype === 'PrinterMark' || subtype === 'TrapNet') {
          if (subtype === 'Link') remainingRefs.push(rawEntry);
          continue;
        }

        const ft = readNameStr(getInheritable(dict, 'FT'));
        if (ft === 'Sig') {
          pageModified = true;
          continue;
        }

        const rectNums = readNumArray(dict.get(PDFName.of('Rect')));
        if (rectNums.length >= 4) {
          const rawW = Math.abs(rectNums[2] - rectNums[0]);
          const rawH = Math.abs(rectNums[3] - rectNums[1]);
          if (rawW < 2 && rawH < 2 && subtype !== 'Line' && subtype !== 'Ink' && subtype !== 'PolyLine') {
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
          }
          continue;
        }

        const cArr = readNumArray(dict.get(PDFName.of('C')));
        const icArr = readNumArray(dict.get(PDFName.of('IC')));
        const caVal = resolve(dict.get(PDFName.of('CA')));
        const opacity = caVal instanceof PDFNumber ? Math.max(0.15, Math.min(1, caVal.asNumber())) : 1;

        let strokeWidth = 2;
        const bsDict = resolve(dict.get(PDFName.of('BS')));
        if (bsDict instanceof PDFDict) {
          const wVal = resolve(bsDict.get(PDFName.of('W')));
          if (wVal instanceof PDFNumber) strokeWidth = Math.max(0, Math.min(10, wVal.asNumber()));
        } else {
          const borderArr = readNumArray(dict.get(PDFName.of('Border')));
          if (borderArr.length >= 3) strokeWidth = Math.max(0, Math.min(10, borderArr[2]));
        }

        const beDict = resolve(dict.get(PDFName.of('BE')));
        const isCloudy =
          beDict instanceof PDFDict && readNameStr(beDict.get(PDFName.of('S'))) === 'C';

        const intent = readNameStr(dict.get(PDFName.of('IT')));
        const contents = decodePdfText(resolve(dict.get(PDFName.of('Contents'))));
        const daRaw = decodePdfText(getInheritable(dict, 'DA'));
        const daStyle = parseDefaultAppearance(daRaw);

        const parsedStroke = rgbArrayToHex(cArr);
        const parsedFill = rgbArrayToHex(icArr);

        const makeStyle = (overrides?: Partial<AnnotationStyle>): AnnotationStyle => ({
          strokeColor: parsedStroke || '#2563EB',
          fillColor: parsedFill || 'transparent',
          opacity,
          strokeWidth: strokeWidth || 2,
          fontSize: daStyle.fontSize || 12,
          textColor: daStyle.textColor || parsedStroke || '#0F172A',
          ...overrides,
        });

        const nextId = () => `ingested-${baseTime}-${pageNumber}-${seq++}`;
        let created: PdfAnnotation | null = null;

        if (subtype === 'FreeText' && baseRect) {
          const clNums = readNumArray(dict.get(PDFName.of('CL')));
          if (intent === 'FreeTextCallout' || clNums.length >= 4) {
            const ptr = clNums.length >= 2 ? toNormPoint(clNums[0], clNums[1]) : undefined;
            created = {
              id: nextId(),
              type: 'callout',
              pageNumber,
              ...baseRect,
              pointerX: ptr?.x,
              pointerY: ptr?.y,
              text: contents,
              style: makeStyle({
                strokeColor: parsedStroke || '#DC2626',
                strokeWidth: Math.max(1, strokeWidth || 1.5),
              }),
              createdAt: baseTime + seq,
            };
          } else if (
            intent === 'FreeTextTypewriter' ||
            (strokeWidth === 0 && !parsedFill) ||
            (!parsedStroke && !parsedFill)
          ) {
            created = {
              id: nextId(),
              type: 'typewriter',
              pageNumber,
              ...baseRect,
              text: contents,
              style: makeStyle({
                strokeColor: daStyle.textColor || parsedStroke || '#0F172A',
                textColor: daStyle.textColor || parsedStroke || '#0F172A',
                strokeWidth: 1,
              }),
              createdAt: baseTime + seq,
            };
          } else {
            created = {
              id: nextId(),
              type: 'textbox',
              pageNumber,
              ...baseRect,
              text: contents,
              style: makeStyle({
                strokeColor: parsedStroke || '#2563EB',
                strokeWidth: Math.max(1, strokeWidth || 1.5),
              }),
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
            style: makeStyle({ strokeColor: parsedStroke || '#D97706', strokeWidth: 1.5 }),
            createdAt: baseTime + seq,
          };
        } else if (subtype === 'Square' && baseRect) {
          created = {
            id: nextId(),
            type: isCloudy || intent === 'SquareCloud' ? 'cloud' : 'rect',
            pageNumber,
            ...baseRect,
            style: makeStyle({ strokeColor: parsedStroke || '#2563EB' }),
            createdAt: baseTime + seq,
          };
        } else if (subtype === 'Polygon' && baseRect) {
          created = {
            id: nextId(),
            type: isCloudy || intent === 'PolygonCloud' ? 'cloud' : 'rect',
            pageNumber,
            ...baseRect,
            style: makeStyle({ strokeColor: parsedStroke || '#DC2626' }),
            createdAt: baseTime + seq,
          };
        } else if (subtype === 'Circle' && baseRect) {
          created = {
            id: nextId(),
            type: 'oval',
            pageNumber,
            ...baseRect,
            style: makeStyle({ strokeColor: parsedStroke || '#2563EB' }),
            createdAt: baseTime + seq,
          };
        } else if (subtype === 'Line') {
          const lNums = readNumArray(dict.get(PDFName.of('L')));
          if (lNums.length < 4 && !baseRect) {
            if (rectNums.length >= 4) {
              pageModified = true;
            } else {
              remainingRefs.push(rawEntry);
            }
            continue;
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
            }
          }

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
            style: makeStyle({ strokeColor: parsedStroke || (lineType === 'arrow' ? '#DC2626' : '#2563EB') }),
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
          created = {
            id: nextId(),
            type: isSingleAreaBox ? 'area-highlight' : 'highlight',
            pageNumber,
            ...baseRect,
            rects: isSingleAreaBox ? undefined : rects.length > 0 ? rects : [baseRect],
            text: contents || undefined,
            style: makeStyle({
              fillColor: parsedStroke || '#FFED00',
              strokeColor: '#D97706',
              opacity: Math.min(1, opacity || 0.85),
            }),
            createdAt: baseTime + seq,
          };
        } else if (
          (subtype === 'Underline' || subtype === 'StrikeOut' || subtype === 'Squiggly') &&
          baseRect
        ) {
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
              strokeColor: parsedStroke || (subtype === 'StrikeOut' ? '#DC2626' : '#16A34A'),
              strokeWidth: 1.5,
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
              style: makeStyle({ strokeColor: parsedStroke || '#2563EB' }),
              createdAt: baseTime + seq,
            };
          } else if (baseRect) {
            created = {
              id: nextId(),
              type: 'rect',
              pageNumber,
              ...baseRect,
              style: makeStyle({ strokeColor: parsedStroke || '#2563EB' }),
              createdAt: baseTime + seq,
            };
          }
        } else if (subtype === 'Stamp' && baseRect) {
          const stampName = readNameStr(dict.get(PDFName.of('Name')));
          const subj = decodePdfText(resolve(dict.get(PDFName.of('Subj'))));
          const label = (contents || subj || stampName || 'APPROVED').replace(/^SB/, '').toUpperCase();
          created = {
            id: nextId(),
            type: 'image-stamp',
            pageNumber,
            ...baseRect,
            text: label,
            style: makeStyle({ strokeColor: parsedStroke || stampColorForLabel(label) }),
            createdAt: baseTime + seq,
          };
        } else if (subtype === 'Widget' && baseRect) {
          const ft = readNameStr(getInheritable(dict, 'FT'));
          const fieldName = decodePdfText(getInheritable(dict, 'T'));
          const fieldVal = decodePdfText(getInheritable(dict, 'V'));
          const defaultVal = decodePdfText(getInheritable(dict, 'DV'));
          if (ft === 'Tx') {
            const ffObj = resolve(getInheritable(dict, 'Ff'));
            const ffFlags = ffObj instanceof PDFNumber ? ffObj.asNumber() : 0;
            const maxLenObj = resolve(getInheritable(dict, 'MaxLen'));
            const maxLength =
              maxLenObj instanceof PDFNumber && maxLenObj.asNumber() > 0
                ? Math.round(maxLenObj.asNumber())
                : undefined;
            const qObj = resolve(getInheritable(dict, 'Q'));
            const qVal = qObj instanceof PDFNumber ? qObj.asNumber() : 0;
            const textAlign: TextAlignment =
              qVal === 1 ? 'center' : qVal === 2 ? 'right' : 'left';

            const mkDict = resolve(dict.get(PDFName.of('MK')));
            let mkBorderHex: string | null = null;
            let mkBgHex: string | null = null;
            let hasExplicitEmptyBorder = false;
            if (mkDict instanceof PDFDict) {
              const bcRaw = resolve(mkDict.get(PDFName.of('BC')));
              if (bcRaw instanceof PDFArray) {
                if (bcRaw.size() === 0) hasExplicitEmptyBorder = true;
                else mkBorderHex = rgbArrayToHex(readNumArray(bcRaw));
              }
              const bgRaw = resolve(mkDict.get(PDFName.of('BG')));
              if (bgRaw instanceof PDFArray && bgRaw.size() > 0) {
                mkBgHex = rgbArrayToHex(readNumArray(bgRaw));
              }
            }

            const bsStyle =
              bsDict instanceof PDFDict ? readNameStr(bsDict.get(PDFName.of('S'))) : '';
            const multiline = Boolean(ffFlags & (1 << 12));
            const formField: FormFieldConfig = {
              shrinkToFit: daStyle.shrinkToFit === true,
              multiline,
              password: Boolean(ffFlags & (1 << 13)),
              readOnly: Boolean(ffFlags & (1 << 0)),
              required: Boolean(ffFlags & (1 << 1)),
              comb: Boolean(ffFlags & (1 << 24)),
              scrollLongText: !Boolean(ffFlags & (1 << 23)),
              ...(maxLength !== undefined ? { maxLength } : {}),
              ...(defaultVal ? { defaultValue: defaultVal } : {}),
              originalFlags: ffFlags,
              ...(daRaw ? { originalDa: daRaw } : {}),
            };

            const resolvedStrokeColor = hasExplicitEmptyBorder
              ? 'transparent'
              : mkBorderHex || parsedStroke || '#60A5FA';
            const resolvedStrokeWidth =
              bsDict instanceof PDFDict && resolve(bsDict.get(PDFName.of('W'))) instanceof PDFNumber
                ? strokeWidth
                : hasExplicitEmptyBorder
                ? 0
                : 1.5;

            created = {
              id: nextId(),
              type: 'form-textfield',
              pageNumber,
              ...baseRect,
              fieldName: fieldName || `Field_${seq}`,
              text: fieldVal || defaultVal || '',
              textAlign,
              formField,
              style: makeStyle({
                strokeColor: resolvedStrokeColor,
                fillColor: mkBgHex || parsedFill || '#EFF6FF',
                borderOpacity: resolvedStrokeColor === 'transparent' || resolvedStrokeWidth === 0 ? 0 : 1,
                fillOpacity: mkBgHex || parsedFill ? 1 : 0.88,
                strokeWidth: resolvedStrokeWidth,
                lineStyle: bsStyle === 'D' ? 'dashed' : 'solid',
                fontSize: daStyle.fontSize || 11,
                fontFamily: daStyle.fontFamily || STANDARD_PDF_FONT_HELVETICA,
                fontWeight: daStyle.fontWeight || 'normal',
                fontStyle: daStyle.fontStyle || 'normal',
                textColor: daStyle.textColor || '#0F172A',
                textAlign,
                verticalAlign: multiline ? 'top' : 'middle',
              }),
              createdAt: baseTime + seq,
            };
          } else if (ft === 'Btn') {
            const asVal = readNameStr(dict.get(PDFName.of('AS')));
            const vName = readNameStr(getInheritable(dict, 'V'));
            const isChecked =
              (asVal && asVal !== 'Off') || (vName && vName !== 'Off') || fieldVal === 'Yes';
            if (isChecked) {
              created = {
                id: nextId(),
                type: 'checkmark',
                pageNumber,
                ...baseRect,
                style: makeStyle({ strokeColor: '#000000', textColor: '#000000', strokeWidth: 2.5 }),
                createdAt: baseTime + seq,
              };
            }
          } else if (ft === 'Sig') {
            pageModified = true;
            continue;
          }
        }

        if (created) {
          // Final bounds check & clamp against actual CropBox/MediaBox dimensions before page rotation
          let keepCreated = true;
          if (created.type === 'line' || created.type === 'arrow' || created.type === 'distance') {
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
                ?.map((r) => clampPtBoxToNorm(r.x * bw, r.y * bh, r.width * bw, r.height * bh))
                .filter((r): r is { x: number; y: number; width: number; height: number } => r !== null);
              created = {
                ...created,
                ...clampedMain,
                ...(created.rects ? { rects: clampedSubRects?.length ? clampedSubRects : [clampedMain] } : {}),
                ...(created.pointerX !== undefined ? { pointerX: clamp01(created.pointerX) } : {}),
                ...(created.pointerY !== undefined ? { pointerY: clamp01(created.pointerY) } : {}),
              };
            }
          }

          if (keepCreated) {
            const finalAnnot =
              pageRot !== 0 ? rotateAnnotationsForPages([created], [pageNumber], pageRot)[0] : created;
            ingested.push(finalAnnot);
            pageModified = true;
          } else {
            pageModified = true;
          }
        } else {
          remainingRefs.push(rawEntry);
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
    });

    if (!modifiedPdf) {
      return { cleanedBytes: pdfBytes, ingestedAnnotations: [] };
    }

    const acroForm = resolve(pdfDoc.catalog.get(PDFName.of('AcroForm')));
    if (acroForm instanceof PDFDict) {
      acroForm.delete(PDFName.of('SigFlags'));
    }

    const cleanedBytes = await pdfDoc.save({ useObjectStreams: false });
    return { cleanedBytes, ingestedAnnotations: ingested };
  } catch {
    return { cleanedBytes: pdfBytes, ingestedAnnotations: [] };
  }
}
