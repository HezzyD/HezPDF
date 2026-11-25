import {
  AFRelationship,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  decodePDFRawStream,
} from 'pdf-lib';
import {
  DistanceScale,
  ExportSanitizationSummary,
  FitMode,
  ImportedPageGroup,
  MeasureSettings,
  OcrPageState,
  OcrResultBlock,
  PageDimension,
  PdfAnnotation,
  VectorLineSnapTarget,
  ZoomMode,
} from '../types/pdf';
import { normalizeImportedPageGroups } from './pageGroups';
import { ingestPdfAnnotations } from './pdfIngestion';
import { flattenAnnotationsToPdf } from './pdfOperations';
import {
  createPdfJsLoadingTask,
  ensurePdfJsWorkerConfigured,
  wasPdfJsPasswordCancelled,
} from './pdfJsConfig';
import {
  PdfPasswordCancelledError,
  PdfPasswordPromptFn,
  SanitizedPdfResult,
  sanitizeAndNormalizePdf,
} from './pdfSanitizer';
import { sanitizeAnnotationContent } from './richText';

export const HEZ_PROJECT_FILENAME = 'hezpdf-project.hez';
const HEZ_MAGIC = 'HEZPDF_PROJECT';
const HEZ_VERSION = 1;

export interface HezUserModifications {
  currentPage: number;
  scale: number;
  fitMode: FitMode;
  zoomMode: ZoomMode;
  scrollLeft: number;
  scrollTop: number;
  pageDimensions: Record<number, PageDimension>;
  distanceScale: DistanceScale;
  measureSettings: MeasureSettings;
  importedPageGroups?: ImportedPageGroup[];
  modifiedAt: number;
}

export interface HezProjectPayload {
  magic: typeof HEZ_MAGIC;
  version: typeof HEZ_VERSION;
  exportedAt: number;
  fileName: string;
  rawPdfBase64: string;
  workingPdfBase64?: string;
  annotations: PdfAnnotation[];
  vectorLines: PdfAnnotation[];
  textLayers: Array<{
    id: string;
    type: string;
    pageNumber: number;
    text: string;
  }>;
  ocrBlocks: OcrResultBlock[];
  ocrPageMeta?: Record<number, OcrPageState>;
  detectedLinesByPage?: Record<number, VectorLineSnapTarget[]>;
  importedPageGroups?: ImportedPageGroup[];
  userModifications: HezUserModifications;
}

export interface ExtractedHezProject {
  isHezProject: boolean;
  originalRawPdfBytes: Uint8Array;
  workingPdfBytes: Uint8Array;
  pageCount: number;
  annotations: PdfAnnotation[];
  ocrBlocks: OcrResultBlock[];
  ocrPageMeta?: Record<number, OcrPageState>;
  detectedLinesByPage?: Record<number, VectorLineSnapTarget[]>;
  importedPageGroups?: ImportedPageGroup[];
  userModifications?: Partial<HezUserModifications>;
  sanitization?: SanitizedPdfResult;
  needsBackgroundSanitization?: boolean;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000; // 32KB chunks prevent call-stack overflow
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, i + CHUNK_SIZE);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

export function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function areBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function decodePdfStringObj(obj: unknown): string {
  if (obj instanceof PDFString || obj instanceof PDFHexString) {
    return obj.decodeText();
  }
  if (obj instanceof PDFName) {
    return obj.decodeText();
  }
  return '';
}

function isHezFileName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return lower === HEZ_PROJECT_FILENAME || lower.endsWith('.hez');
}

function getFileSpecName(
  doc: PDFDocument,
  fileSpec: PDFDict
): string {
  const resolve = (v: unknown) => (v instanceof PDFRef ? doc.context.lookup(v) : v);
  const uf = decodePdfStringObj(resolve(fileSpec.get(PDFName.of('UF'))));
  if (uf) return uf;
  const f = decodePdfStringObj(resolve(fileSpec.get(PDFName.of('F'))));
  return f;
}

function stripExistingHezAttachments(doc: PDFDocument): void {
  const resolve = (v: unknown): unknown => {
    let curr = v;
    let guard = 0;
    while (curr instanceof PDFRef && guard < 8) {
      curr = doc.context.lookup(curr);
      guard++;
    }
    return curr;
  };

  const removedRefs = new Set<string>();

  const pruneNameTreeNode = (nodeObj: unknown) => {
    const node = resolve(nodeObj);
    if (!(node instanceof PDFDict)) return;

    const namesArr = resolve(node.get(PDFName.of('Names')));
    if (namesArr instanceof PDFArray) {
      const kept: Array<ReturnType<PDFArray['get']>> = [];
      for (let i = 0; i + 1 < namesArr.size(); i += 2) {
        const keyObj = namesArr.get(i);
        const valObj = namesArr.get(i + 1);
        const keyStr = decodePdfStringObj(resolve(keyObj));
        const valDict = resolve(valObj);
        const specName = valDict instanceof PDFDict ? getFileSpecName(doc, valDict) : '';
        if (isHezFileName(keyStr) || isHezFileName(specName)) {
          if (valObj instanceof PDFRef) {
            removedRefs.add(valObj.toString());
          }
          continue;
        }
        kept.push(keyObj, valObj);
      }
      if (kept.length !== namesArr.size()) {
        node.set(PDFName.of('Names'), doc.context.obj(kept));
      }
    }

    const kidsArr = resolve(node.get(PDFName.of('Kids')));
    if (kidsArr instanceof PDFArray) {
      for (let i = 0; i < kidsArr.size(); i++) {
        pruneNameTreeNode(kidsArr.get(i));
      }
    }
  };

  const namesDict = resolve(doc.catalog.get(PDFName.of('Names')));
  if (namesDict instanceof PDFDict) {
    const embeddedFiles = resolve(namesDict.get(PDFName.of('EmbeddedFiles')));
    if (embeddedFiles) {
      pruneNameTreeNode(embeddedFiles);
    }
  }

  const afArr = resolve(doc.catalog.get(PDFName.of('AF')));
  if (afArr instanceof PDFArray) {
    const keptAf: Array<ReturnType<PDFArray['get']>> = [];
    for (let i = 0; i < afArr.size(); i++) {
      const item = afArr.get(i);
      if (item instanceof PDFRef && removedRefs.has(item.toString())) {
        continue;
      }
      const resolvedItem = resolve(item);
      if (resolvedItem instanceof PDFDict && isHezFileName(getFileSpecName(doc, resolvedItem))) {
        continue;
      }
      keptAf.push(item);
    }
    if (keptAf.length !== afArr.size()) {
      doc.catalog.set(PDFName.of('AF'), doc.context.obj(keptAf));
    }
  }
}

export async function exportPdfWithHezProject(params: {
  originalRawPdfBytes: Uint8Array;
  workingPdfBytes: Uint8Array;
  fileName: string;
  annotations: PdfAnnotation[];
  ocrBlocks: OcrResultBlock[];
  ocrPageMeta?: Record<number, OcrPageState>;
  detectedLinesByPage?: Record<number, VectorLineSnapTarget[]>;
  importedPageGroups?: ImportedPageGroup[];
  userModifications: HezUserModifications;
  stepLogs?: string[];
  exportSanitizationOut?: ExportSanitizationSummary;
}): Promise<Uint8Array> {
  const {
    originalRawPdfBytes,
    workingPdfBytes,
    fileName,
    annotations,
    ocrBlocks,
    ocrPageMeta,
    detectedLinesByPage,
    importedPageGroups,
    userModifications,
    stepLogs,
    exportSanitizationOut,
  } = params;

  const log = (msg: string) => {
    if (stepLogs) stepLogs.push(`[${new Date().toISOString()}] ${msg}`);
  };

  log(`Starting HezPDF export for "${fileName}"`);
  const flattenedVisualBytes =
    annotations.length > 0
      ? await flattenAnnotationsToPdf(
          workingPdfBytes,
          annotations,
          userModifications.measureSettings,
          stepLogs,
          exportSanitizationOut
        )
      : workingPdfBytes;

  log(`Loading flattened PDF (${flattenedVisualBytes.byteLength} bytes) to attach .hez payload`);
  let cleanExportBytes = flattenedVisualBytes;
  let outDoc: PDFDocument;
  try {
    const candidate = await PDFDocument.load(cleanExportBytes, {
      ignoreEncryption: false,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
    if (candidate.isEncrypted || candidate.getPageCount() === 0) {
      throw new Error('Working PDF is encrypted or invalid during export.');
    }
    outDoc = candidate;
  } catch {
    log('Normalizing working PDF via 3-tier sanitization funnel before export');
    const sanitized = await sanitizeAndNormalizePdf(cleanExportBytes);
    cleanExportBytes = sanitized.cleanPdfBytes;
    outDoc = await PDFDocument.load(cleanExportBytes, {
      ignoreEncryption: false,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
  }

  // Replace any prior embedded .hez payload cleanly rather than duplicating streams
  stripExistingHezAttachments(outDoc);

  const sanitizedAnnotations = annotations.map((a) => {
    if (!a.text && (!a.runs || a.runs.length === 0)) return a;
    const san = sanitizeAnnotationContent(a);
    return san.changed ? { ...a, text: san.text, runs: san.runs } : a;
  });

  const vectorLines = sanitizedAnnotations.filter(
    (a) => a.type === 'line' || a.type === 'arrow' || a.type === 'distance'
  );
  const textLayers = sanitizedAnnotations
    .filter((a) => typeof a.text === 'string' && a.text.length > 0)
    .map((a) => ({
      id: a.id,
      type: a.type,
      pageNumber: a.pageNumber,
      text: a.text || '',
    }));

  const payload: HezProjectPayload = {
    magic: HEZ_MAGIC,
    version: HEZ_VERSION,
    exportedAt: Date.now(),
    fileName,
    rawPdfBase64: uint8ToBase64(originalRawPdfBytes),
    workingPdfBase64: !areBytesEqual(workingPdfBytes, originalRawPdfBytes)
      ? uint8ToBase64(workingPdfBytes)
      : undefined,
    annotations: sanitizedAnnotations,
    vectorLines,
    textLayers,
    ocrBlocks,
    ocrPageMeta,
    detectedLinesByPage,
    importedPageGroups: importedPageGroups ?? userModifications.importedPageGroups,
    userModifications,
  };

  const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
  await outDoc.attach(payloadBytes, HEZ_PROJECT_FILENAME, {
    mimeType: 'application/json',
    description: 'HezPDF Editable Project State (.hez)',
    creationDate: new Date(),
    modificationDate: new Date(),
    afRelationship: AFRelationship.Source,
  });

  return outDoc.save({ useObjectStreams: false });
}

export async function loadPdfOrHezProject(
  incomingBytes: Uint8Array,
  options?: { onPasswordPrompt?: PdfPasswordPromptFn; deferSanitization?: boolean }
): Promise<ExtractedHezProject> {
  let effectivePasswordPrompt: PdfPasswordPromptFn | undefined = options?.onPasswordPrompt;

  if (options?.deferSanitization) {
    let capturedPassword: string | null = null;
    let promptedForPassword = false;
    const probePasswordPrompt: PdfPasswordPromptFn | undefined = options?.onPasswordPrompt
      ? async (isRetry: boolean) => {
          promptedForPassword = true;
          const pw = await options.onPasswordPrompt!(isRetry);
          capturedPassword = pw;
          return pw;
        }
      : undefined;

    await ensurePdfJsWorkerConfigured();
    const loadingTask = createPdfJsLoadingTask(incomingBytes, probePasswordPrompt);
    let probeDoc: Awaited<typeof loadingTask.promise> | null = null;
    let fallBackToSync = false;

    try {
      try {
        probeDoc = await loadingTask.promise;
      } catch (probeErr) {
        if (wasPdfJsPasswordCancelled(loadingTask)) {
          throw new PdfPasswordCancelledError();
        }
        fallBackToSync = true;
      }

      if (!fallBackToSync && probeDoc) {
        if (probeDoc.isPureXfa || probeDoc.numPages <= 0) {
          fallBackToSync = true;
        } else if (promptedForPassword) {
          // User-password-encrypted PDF: unlock synchronously once using the already-entered password
          // so subsequent PDF.js rendering and editing operate on unlocked bytes without re-prompting.
          if (capturedPassword !== null && options?.onPasswordPrompt) {
            let usedCaptured = false;
            const origPrompt = options.onPasswordPrompt;
            const savedPw = capturedPassword;
            effectivePasswordPrompt = async (isRetry: boolean) => {
              if (!isRetry && !usedCaptured) {
                usedCaptured = true;
                return savedPw;
              }
              return origPrompt(isRetry);
            };
          }
          fallBackToSync = true;
        } else {
          const pageCount = probeDoc.numPages;
          let isHezProject = false;
          let originalRawPdfBytes = incomingBytes;
          let workingPdfBytes = incomingBytes;
          let annotations: PdfAnnotation[] = [];
          let ocrBlocks: OcrResultBlock[] = [];
          let ocrPageMeta: Record<number, OcrPageState> = {};
          let detectedLinesByPage: Record<number, VectorLineSnapTarget[]> = {};
          let importedPageGroups: ImportedPageGroup[] | undefined;
          let userModifications: Partial<HezUserModifications> | undefined;

          try {
            const attachments = (await probeDoc.getAttachments()) as Record<
              string,
              { filename?: string; content?: Uint8Array }
            > | null;
            if (attachments && typeof attachments === 'object') {
              for (const [key, att] of Object.entries(attachments)) {
                const candidateName =
                  (att && typeof att.filename === 'string' && att.filename) || key;
                if (!isHezFileName(candidateName) || !(att?.content instanceof Uint8Array)) {
                  continue;
                }
                const jsonText = new TextDecoder('utf-8').decode(att.content);
                const parsed = JSON.parse(jsonText) as Partial<HezProjectPayload>;
                if (
                  parsed &&
                  parsed.magic === HEZ_MAGIC &&
                  typeof parsed.rawPdfBase64 === 'string'
                ) {
                  isHezProject = true;
                  originalRawPdfBytes = base64ToUint8(parsed.rawPdfBase64);
                  workingPdfBytes =
                    typeof parsed.workingPdfBase64 === 'string' &&
                    parsed.workingPdfBase64.length > 0
                      ? base64ToUint8(parsed.workingPdfBase64)
                      : originalRawPdfBytes;
                  annotations = Array.isArray(parsed.annotations)
                    ? (parsed.annotations as PdfAnnotation[])
                    : [];
                  ocrBlocks = Array.isArray(parsed.ocrBlocks)
                    ? (parsed.ocrBlocks as OcrResultBlock[])
                    : [];
                  ocrPageMeta =
                    parsed.ocrPageMeta && typeof parsed.ocrPageMeta === 'object'
                      ? (parsed.ocrPageMeta as Record<number, OcrPageState>)
                      : {};
                  detectedLinesByPage =
                    parsed.detectedLinesByPage && typeof parsed.detectedLinesByPage === 'object'
                      ? (parsed.detectedLinesByPage as Record<number, VectorLineSnapTarget[]>)
                      : {};
                  const rawImportedGroups = Array.isArray(parsed.importedPageGroups)
                    ? (parsed.importedPageGroups as ImportedPageGroup[])
                    : Array.isArray(parsed.userModifications?.importedPageGroups)
                    ? (parsed.userModifications?.importedPageGroups as ImportedPageGroup[])
                    : undefined;
                  importedPageGroups = normalizeImportedPageGroups(
                    rawImportedGroups,
                    pageCount,
                    parsed.fileName || 'Document.pdf'
                  );
                  userModifications = parsed.userModifications;
                  break;
                }
              }
            }
          } catch (attErr) {
            console.warn('Could not inspect PDF.js attachments for .hez payload:', attErr);
          }

          return {
            isHezProject,
            originalRawPdfBytes,
            workingPdfBytes,
            pageCount,
            annotations,
            ocrBlocks,
            ocrPageMeta,
            detectedLinesByPage,
            importedPageGroups,
            userModifications,
            sanitization: undefined,
            needsBackgroundSanitization: true,
          };
        }
      }
    } finally {
      try {
        await probeDoc?.cleanup();
      } catch {
        // ignore
      }
      try {
        await loadingTask.destroy();
      } catch {
        // ignore
      }
    }
  }

  try {
    const pdfDoc = await PDFDocument.load(incomingBytes, {
      ignoreEncryption: true,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });

    const resolve = (v: unknown): unknown => {
      let curr = v;
      let guard = 0;
      while (curr instanceof PDFRef && guard < 8) {
        curr = pdfDoc.context.lookup(curr);
        guard++;
      }
      return curr;
    };

    const candidateSpecs: Array<{ name: string; spec: PDFDict }> = [];

    const collectFromNameTree = (nodeObj: unknown) => {
      const node = resolve(nodeObj);
      if (!(node instanceof PDFDict)) return;

      const namesArr = resolve(node.get(PDFName.of('Names')));
      if (namesArr instanceof PDFArray) {
        for (let i = 0; i + 1 < namesArr.size(); i += 2) {
          const nameKey = decodePdfStringObj(resolve(namesArr.get(i)));
          const spec = resolve(namesArr.get(i + 1));
          if (spec instanceof PDFDict) {
            candidateSpecs.push({
              name: nameKey || getFileSpecName(pdfDoc, spec),
              spec,
            });
          }
        }
      }

      const kidsArr = resolve(node.get(PDFName.of('Kids')));
      if (kidsArr instanceof PDFArray) {
        for (let i = 0; i < kidsArr.size(); i++) {
          collectFromNameTree(kidsArr.get(i));
        }
      }
    };

    const namesDict = resolve(pdfDoc.catalog.get(PDFName.of('Names')));
    if (namesDict instanceof PDFDict) {
      const embeddedFiles = resolve(namesDict.get(PDFName.of('EmbeddedFiles')));
      if (embeddedFiles) {
        collectFromNameTree(embeddedFiles);
      }
    }

    const afArr = resolve(pdfDoc.catalog.get(PDFName.of('AF')));
    if (afArr instanceof PDFArray) {
      for (let i = 0; i < afArr.size(); i++) {
        const spec = resolve(afArr.get(i));
        if (spec instanceof PDFDict) {
          candidateSpecs.push({
            name: getFileSpecName(pdfDoc, spec),
            spec,
          });
        }
      }
    }

    for (const candidate of candidateSpecs) {
      const specName = candidate.name || getFileSpecName(pdfDoc, candidate.spec);
      if (!isHezFileName(specName)) continue;

      const efDict = resolve(candidate.spec.get(PDFName.of('EF')));
      if (!(efDict instanceof PDFDict)) continue;

      const streamObj =
        resolve(efDict.get(PDFName.of('UF'))) ||
        resolve(efDict.get(PDFName.of('F')));

      if (!(streamObj instanceof PDFStream)) continue;

      const rawBytes =
        streamObj instanceof PDFRawStream
          ? decodePDFRawStream(streamObj).decode()
          : streamObj.getContents();

      const jsonText = new TextDecoder('utf-8').decode(rawBytes);
      const parsed = JSON.parse(jsonText) as Partial<HezProjectPayload>;

      if (
        parsed &&
        parsed.magic === HEZ_MAGIC &&
        typeof parsed.rawPdfBase64 === 'string'
      ) {
        const originalRawPdfBytes = base64ToUint8(parsed.rawPdfBase64);
        const workingPdfBytes =
          typeof parsed.workingPdfBase64 === 'string' && parsed.workingPdfBase64.length > 0
            ? base64ToUint8(parsed.workingPdfBase64)
            : originalRawPdfBytes;
        const annotations = Array.isArray(parsed.annotations)
          ? (parsed.annotations as PdfAnnotation[])
          : [];
        const ocrBlocks = Array.isArray(parsed.ocrBlocks)
          ? (parsed.ocrBlocks as OcrResultBlock[])
          : [];
        const ocrPageMeta =
          parsed.ocrPageMeta && typeof parsed.ocrPageMeta === 'object'
            ? (parsed.ocrPageMeta as Record<number, OcrPageState>)
            : undefined;
        const detectedLinesByPage =
          parsed.detectedLinesByPage && typeof parsed.detectedLinesByPage === 'object'
            ? (parsed.detectedLinesByPage as Record<number, VectorLineSnapTarget[]>)
            : undefined;
        const rawImportedGroups = Array.isArray(parsed.importedPageGroups)
          ? (parsed.importedPageGroups as ImportedPageGroup[])
          : Array.isArray(parsed.userModifications?.importedPageGroups)
          ? (parsed.userModifications?.importedPageGroups as ImportedPageGroup[])
          : undefined;

        const rawWorkingSameAsOriginal = areBytesEqual(workingPdfBytes, originalRawPdfBytes);
        let normalizedOriginal = originalRawPdfBytes;
        let normalizedWorking = workingPdfBytes;
        let sanitization: SanitizedPdfResult | undefined;

        try {
          sanitization = await sanitizeAndNormalizePdf(
            workingPdfBytes,
            effectivePasswordPrompt
          );
          normalizedWorking = sanitization.cleanPdfBytes;
          if (rawWorkingSameAsOriginal) {
            normalizedOriginal = sanitization.cleanPdfBytes;
          }
        } catch (sanErr) {
          if (sanErr instanceof PdfPasswordCancelledError) {
            throw sanErr;
          }
          console.warn('Could not normalize restored .hez working PDF; using stored bytes.', sanErr);
        }

        let resolvedPageCount = pdfDoc.getPageCount();
        try {
          const workingDoc = await PDFDocument.load(normalizedWorking, {
            ignoreEncryption: true,
            throwOnInvalidObject: false,
            updateMetadata: false,
          });
          if (workingDoc.getPageCount() > 0) {
            resolvedPageCount = workingDoc.getPageCount();
          }
        } catch {
          // keep outer pdfDoc count
        }

        const importedPageGroups = normalizeImportedPageGroups(
          rawImportedGroups,
          resolvedPageCount,
          parsed.fileName || 'Document.pdf'
        );

        return {
          isHezProject: true,
          originalRawPdfBytes: normalizedOriginal,
          workingPdfBytes: normalizedWorking,
          pageCount: resolvedPageCount,
          annotations,
          ocrBlocks,
          ocrPageMeta,
          detectedLinesByPage,
          importedPageGroups,
          userModifications: parsed.userModifications,
          sanitization,
          needsBackgroundSanitization: false,
        };
      }
    }
  } catch (err) {
    if (err instanceof PdfPasswordCancelledError) {
      throw err;
    }
    console.warn('No valid .hez payload found; falling back to standard PDF sanitization.', err);
  }

  // Standard flat PDF: run 3-Tier Sanitization & Normalization Funnel first, then extract native /Annots
  const sanitized = await sanitizeAndNormalizePdf(incomingBytes, effectivePasswordPrompt);
  const { cleanedBytes, ingestedAnnotations } = await ingestPdfAnnotations(sanitized.cleanPdfBytes);
  let pageCount = 1;
  try {
    const cleanDoc = await PDFDocument.load(cleanedBytes, {
      ignoreEncryption: true,
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
    pageCount = Math.max(1, cleanDoc.getPageCount());
  } catch {
    pageCount = 1;
  }
  return {
    isHezProject: false,
    originalRawPdfBytes: sanitized.cleanPdfBytes,
    workingPdfBytes: cleanedBytes,
    pageCount,
    annotations: ingestedAnnotations,
    ocrBlocks: [],
    ocrPageMeta: {},
    detectedLinesByPage: {},
    sanitization: sanitized,
    needsBackgroundSanitization: false,
  };
}
