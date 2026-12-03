import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  File as FileIcon,
  FileOutput,
  FileText,
  FolderOpen,
  GripVertical,
  Loader2,
  Mail,
  Minimize2,
  Paperclip,
  Plus,
  Save,
  Share2,
  X,
} from 'lucide-react';
import type { MeasureSettings, OcrResultBlock, PdfAnnotation } from '../types/pdf';
import type { BlueprintSheetMeta } from '../utils/blueprintSheetIndex';
import { dirnameFromPath, getDesktopBridge } from '../utils/desktopBridge';
import {
  type PdfAttachmentInspection,
  type PdfCompressionLevel,
  type PdfCompressionProgress,
  compressPdfDocument,
  inspectPdfAttachments,
} from '../utils/pdfCompression';
import { buildSmartExtractFilename } from '../utils/splitPdfExport';
import { OVERLAY_TIER_Z, OverlayPortal } from '../utils/uiStacking';

const MB = 1024 * 1024;
const GMAIL_WARN_BYTES = 20 * MB;
const GMAIL_LIMIT_BYTES = 25 * MB;

type ModalStep = 1 | 2 | 3;
type CompressionSelection = 'none' | PdfCompressionLevel;

export interface EmailOpenTabOption {
  id: string;
  fileName: string;
  filePath?: string | null;
  pdfBytes: Uint8Array;
  annotations: PdfAnnotation[];
  defaultMeasureSettings?: MeasureSettings;
  isDirty: boolean;
  hasIngestedAnnotations?: boolean;
}

export interface EmailSaveActionResult {
  saved: boolean;
  fileName?: string;
  filePath?: string | null;
  savedBytes?: Uint8Array | null;
}

export interface EmailSinglePageExtractResult {
  saved: boolean;
  fileName: string;
  filePath?: string | null;
  extractedWorkingBytes: Uint8Array;
  savedPdfBytes: Uint8Array;
  remappedAnnotations: PdfAnnotation[];
  pageNumber: number;
}

export interface EmailCompressModalProps {
  activeTabId: string;
  fileName: string;
  filePath?: string | null;
  sourcePdfBytes: Uint8Array;
  annotations: PdfAnnotation[];
  defaultMeasureSettings?: MeasureSettings;
  currentPage: number;
  numPages: number;
  isDirty: boolean;
  isUntitled: boolean;
  hasIngestedAnnotations: boolean;
  canSaveInPlace: boolean;
  openTabs: EmailOpenTabOption[];
  isBlueprintMode: boolean;
  sheetMetaByPage?: Map<number, BlueprintSheetMeta> | null;
  pdfDocRevision: number;
  ocrBlocks: OcrResultBlock[];
  onSaveInPlace: () => Promise<EmailSaveActionResult>;
  onSaveAs: () => Promise<EmailSaveActionResult>;
  onSaveTabInPlace: (tabId: string) => Promise<EmailSaveActionResult>;
  onSaveTabAs: (tabId: string) => Promise<EmailSaveActionResult>;
  onExtractCurrentPageSaveAs: (
    suggestedFileName: string
  ) => Promise<EmailSinglePageExtractResult | null>;
  onSaveCompressedCopy: (
    compressedBytes: Uint8Array,
    suggestedFileName: string
  ) => Promise<boolean>;
  onClose: () => void;
  onToast?: (message: string) => void;
}

interface EmailAttachmentItem {
  id: string;
  kind: 'primary-pdf' | 'tab-pdf' | 'other-file';
  isPrimary: boolean;
  isPdf: boolean;
  name: string;
  filePath?: string | null;
  tabId?: string;
  tabDirty?: boolean;
  workingBytes?: Uint8Array | null;
  savedBytes?: Uint8Array | null;
  annotations?: PdfAnnotation[];
  defaultMeasureSettings?: MeasureSettings;
  originalSizeBytes: number;
  compressedBytes?: Uint8Array | null;
  compressedSizeBytes?: number | null;
  imagesEvaluated?: number;
  imagesCompressed?: number;
  isSinglePageExtract?: boolean;
  extractedPageNumber?: number;
  browserFile?: File;
}

interface StagedEmailFile {
  id: string;
  name: string;
  sizeBytes: number;
  path: string | null;
  isTemp: boolean;
  isCompressed: boolean;
  isPdf: boolean;
  bytes?: Uint8Array | null;
  browserFile?: File;
}

function formatCompactFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MB) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / MB).toFixed(2)} MB`;
}

function formatAttachmentSizeMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0';
  const mb = bytes / MB;
  if (mb < 0.05) return '<0.1';
  return mb.toFixed(1);
}

function buildCompressedCopyFileName(fileName: string): string {
  const trimmed = (fileName || 'document.pdf').trim() || 'document.pdf';
  const base = trimmed.replace(/\.pdf$/i, '') || 'document';
  return `${base}_compressed.pdf`;
}

function triggerFileDownload(bytes: Uint8Array, fileName: string, mimeType: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export const EmailCompressModal: React.FC<EmailCompressModalProps> = ({
  activeTabId,
  fileName,
  filePath,
  sourcePdfBytes,
  annotations,
  defaultMeasureSettings,
  currentPage,
  numPages,
  isDirty,
  isUntitled,
  hasIngestedAnnotations,
  canSaveInPlace,
  openTabs,
  isBlueprintMode,
  sheetMetaByPage,
  pdfDocRevision,
  ocrBlocks,
  onSaveInPlace,
  onSaveAs,
  onSaveTabInPlace,
  onSaveTabAs,
  onExtractCurrentPageSaveAs,
  onSaveCompressedCopy,
  onClose,
  onToast,
}) => {
  const desktop = useMemo(() => getDesktopBridge(), []);

  const [step, setStep] = useState<ModalStep>(1);

  // Track active document's live saved state inside the modal so Step 1 updates seamlessly
  const [docFileName, setDocFileName] = useState<string>(fileName || 'Document.pdf');
  const [docFilePath, setDocFilePath] = useState<string | null>(filePath ?? null);
  const [docIsDirty, setDocIsDirty] = useState<boolean>(isDirty);
  const [docIsUntitled, setDocIsUntitled] = useState<boolean>(isUntitled);
  const [docHasIngested, setDocHasIngested] = useState<boolean>(hasIngestedAnnotations);
  const [docCanSaveInPlace, setDocCanSaveInPlace] = useState<boolean>(canSaveInPlace);

  // Sync if props update while modal is open
  useEffect(() => {
    setDocFileName(fileName || 'Document.pdf');
  }, [fileName]);
  useEffect(() => {
    setDocFilePath(filePath ?? null);
  }, [filePath]);
  useEffect(() => {
    setDocIsDirty(isDirty);
  }, [isDirty]);
  useEffect(() => {
    setDocIsUntitled(isUntitled);
  }, [isUntitled]);
  useEffect(() => {
    setDocHasIngested(hasIngestedAnnotations);
  }, [hasIngestedAnnotations]);
  useEffect(() => {
    setDocCanSaveInPlace(canSaveInPlace);
  }, [canSaveInPlace]);

  const [step1Busy, setStep1Busy] = useState<boolean>(false);
  const [step1Error, setStep1Error] = useState<string | null>(null);

  // Right-scrolled path bar ref
  const pathScrollRef = useRef<HTMLDivElement | null>(null);
  const displayPath = docFilePath || docFileName;

  useLayoutEffect(() => {
    const el = pathScrollRef.current;
    if (el) {
      el.scrollLeft = el.scrollWidth;
    }
  }, [displayPath, step]);

  // Attachment list (primary PDF + extra open tabs + extra external files)
  const [attachments, setAttachments] = useState<EmailAttachmentItem[]>(() => [
    {
      id: 'primary',
      kind: 'primary-pdf',
      isPrimary: true,
      isPdf: true,
      name: fileName || 'Document.pdf',
      filePath: filePath ?? null,
      tabId: activeTabId,
      tabDirty: isDirty || hasIngestedAnnotations,
      workingBytes: sourcePdfBytes,
      savedBytes: null,
      annotations,
      defaultMeasureSettings,
      originalSizeBytes: sourcePdfBytes.byteLength,
    },
  ]);

  const [tabPickerOpen, setTabPickerOpen] = useState<boolean>(false);
  const tabPickerRef = useRef<HTMLDivElement | null>(null);
  const otherFileInputRef = useRef<HTMLInputElement | null>(null);

  // Compression state (default to Lossless Uneditable Copy)
  const [compressionMode, setCompressionMode] = useState<CompressionSelection>('lossless');
  const [grayscale, setGrayscale] = useState<boolean>(false);
  const [removeEmbeddedAttachments, setRemoveEmbeddedAttachments] = useState<boolean>(true);
  const [embeddedInspection, setEmbeddedInspection] = useState<PdfAttachmentInspection>({
    count: 0,
    totalBytes: 0,
  });
  const [isCompressing, setIsCompressing] = useState<boolean>(false);
  const [compressionProgress, setCompressionProgress] = useState<PdfCompressionProgress | null>(
    null
  );
  const [compressionError, setCompressionError] = useState<string | null>(null);
  const [hasRunCompressionForCurrentConfig, setHasRunCompressionForCurrentConfig] =
    useState<boolean>(false);
  const [isSavingCopy, setIsSavingCopy] = useState<boolean>(false);
  const [savingAttachmentId, setSavingAttachmentId] = useState<string | null>(null);

  // Step 3 staging & delivery state
  const [isStaging, setIsStaging] = useState<boolean>(false);
  const [stagedFiles, setStagedFiles] = useState<StagedEmailFile[]>([]);
  const [stageError, setStageError] = useState<string | null>(null);
  const [copiedToClipboard, setCopiedToClipboard] = useState<boolean>(false);
  const [isDraggingOut, setIsDraggingOut] = useState<boolean>(false);

  const abortControllerRef = useRef<AbortController | null>(null);
  const dragGestureCleanupRef = useRef<(() => void) | null>(null);

  // Abort any running compression and clean up any active drag gesture listeners on unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      dragGestureCleanupRef.current?.();
      dragGestureCleanupRef.current = null;
    };
  }, []);

  // Close open-tab picker on outside click
  useEffect(() => {
    if (!tabPickerOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (tabPickerRef.current && !tabPickerRef.current.contains(e.target as Node)) {
        setTabPickerOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    return () => window.removeEventListener('mousedown', handleOutside);
  }, [tabPickerOpen]);

  // Close on Escape when idle
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (step1Busy || isCompressing || isStaging || isSavingCopy || savingAttachmentId !== null) return;
      if (tabPickerOpen) {
        setTabPickerOpen(false);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [step1Busy, isCompressing, isStaging, isSavingCopy, savingAttachmentId, tabPickerOpen, onClose]);

  // Inspect embedded PDF attachments across all in-memory PDF items
  const pdfInspectKey = useMemo(
    () =>
      attachments
        .filter((a) => a.isPdf)
        .map((a) => `${a.id}:${a.originalSizeBytes}:${a.name}`)
        .join('|'),
    [attachments]
  );

  useEffect(() => {
    let cancelled = false;
    const pdfsWithBytes = attachments.filter((a) => a.isPdf && (a.workingBytes || a.savedBytes));
    if (pdfsWithBytes.length === 0) {
      setEmbeddedInspection({ count: 0, totalBytes: 0 });
      return;
    }

    void Promise.all(
      pdfsWithBytes.map((item) => inspectPdfAttachments((item.workingBytes || item.savedBytes)!))
    ).then((results) => {
      if (cancelled) return;
      let count = 0;
      let totalBytes = 0;
      for (const info of results) {
        count += info.count;
        totalBytes += info.totalBytes;
      }
      setEmbeddedInspection({ count, totalBytes });
    });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfInspectKey]);

  const smartSinglePageFileName = useMemo(
    () =>
      buildSmartExtractFilename({
        pages: [currentPage],
        totalPages: Math.max(1, numPages),
        isBlueprintMode,
        sourceFileName: docFileName,
        sheetMetaByPage,
        tabId: activeTabId,
        revision: pdfDocRevision,
        ocrBlocks,
      }),
    [
      currentPage,
      numPages,
      isBlueprintMode,
      docFileName,
      sheetMetaByPage,
      activeTabId,
      pdfDocRevision,
      ocrBlocks,
    ]
  );

  const needsSaveInStep1 = docIsDirty || docIsUntitled || docHasIngested;

  const updatePrimaryAttachment = useCallback((patch: Partial<EmailAttachmentItem>) => {
    setAttachments((prev) =>
      prev.map((item) =>
        item.isPrimary
          ? {
              ...item,
              ...patch,
              compressedBytes: null,
              compressedSizeBytes: null,
              imagesEvaluated: undefined,
              imagesCompressed: undefined,
            }
          : item
      )
    );
    setHasRunCompressionForCurrentConfig(false);
    setCompressionError(null);
  }, []);

  const clearCompressionOutputs = useCallback(() => {
    setAttachments((prev) =>
      prev.map((item) => ({
        ...item,
        compressedBytes: null,
        compressedSizeBytes: null,
        imagesEvaluated: undefined,
        imagesCompressed: undefined,
      }))
    );
    setHasRunCompressionForCurrentConfig(false);
    setCompressionError(null);
    setCompressionProgress(null);
  }, []);

  // Step 1 Handlers
  const handleStep1Save = async () => {
    if (step1Busy) return;
    setStep1Busy(true);
    setStep1Error(null);
    try {
      const res = await onSaveInPlace();
      if (res.saved) {
        const nextName = res.fileName || docFileName;
        const nextPath = res.filePath !== undefined ? res.filePath : docFilePath;
        setDocFileName(nextName);
        setDocFilePath(nextPath);
        setDocIsDirty(false);
        setDocIsUntitled(false);
        setDocHasIngested(false);
        setDocCanSaveInPlace(Boolean(nextPath));
        updatePrimaryAttachment({
          name: nextName,
          filePath: nextPath,
          tabDirty: false,
          savedBytes: res.savedBytes ?? null,
          originalSizeBytes: res.savedBytes ? res.savedBytes.byteLength : sourcePdfBytes.byteLength,
          isSinglePageExtract: false,
          extractedPageNumber: undefined,
        });
        setStep(2);
      }
    } catch (err) {
      setStep1Error(err instanceof Error ? err.message : 'Could not save PDF.');
    } finally {
      setStep1Busy(false);
    }
  };

  const handleStep1SaveAs = async () => {
    if (step1Busy) return;
    setStep1Busy(true);
    setStep1Error(null);
    try {
      const res = await onSaveAs();
      if (res.saved) {
        const nextName = res.fileName || docFileName;
        const nextPath = res.filePath !== undefined ? res.filePath : docFilePath;
        setDocFileName(nextName);
        setDocFilePath(nextPath);
        setDocIsDirty(false);
        setDocIsUntitled(false);
        setDocHasIngested(false);
        setDocCanSaveInPlace(Boolean(nextPath));
        updatePrimaryAttachment({
          name: nextName,
          filePath: nextPath,
          tabDirty: false,
          savedBytes: res.savedBytes ?? null,
          originalSizeBytes: res.savedBytes ? res.savedBytes.byteLength : sourcePdfBytes.byteLength,
          isSinglePageExtract: false,
          extractedPageNumber: undefined,
        });
        setStep(2);
      }
    } catch (err) {
      setStep1Error(err instanceof Error ? err.message : 'Could not save PDF.');
    } finally {
      setStep1Busy(false);
    }
  };

  const handleStep1SendCurrentPageOnly = async () => {
    if (step1Busy) return;
    setStep1Busy(true);
    setStep1Error(null);
    try {
      const res = await onExtractCurrentPageSaveAs(smartSinglePageFileName);
      if (res && res.saved) {
        const nextAttachments: EmailAttachmentItem[] = attachments.map((item) =>
          item.isPrimary
            ? {
                ...item,
                name: res.fileName,
                filePath: res.filePath ?? null,
                tabDirty: false,
                workingBytes: res.extractedWorkingBytes,
                savedBytes: res.savedPdfBytes,
                annotations: res.remappedAnnotations,
                originalSizeBytes: res.savedPdfBytes.byteLength,
                compressedBytes: null,
                compressedSizeBytes: null,
                imagesEvaluated: undefined,
                imagesCompressed: undefined,
                isSinglePageExtract: true,
                extractedPageNumber: res.pageNumber,
              }
            : item
        );
        setAttachments(nextAttachments);
        setHasRunCompressionForCurrentConfig(false);
        setCompressionError(null);
        await stageAndProceedToStep3(nextAttachments, { autoCopyToClipboard: true });
      }
    } catch (err) {
      setStep1Error(
        err instanceof Error ? err.message : `Could not extract Page ${currentPage}.`
      );
    } finally {
      setStep1Busy(false);
    }
  };

  const handleStep1Continue = () => {
    if (step1Busy) return;
    setStep1Error(null);
    setStep(2);
  };

  // Step 2: Add Open Tab / Add Other File / Remove extra file
  const attachedTabIds = useMemo(() => {
    const ids = new Set<string>();
    for (const item of attachments) {
      if (item.tabId) ids.add(item.tabId);
    }
    return ids;
  }, [attachments]);

  const availableOpenTabs = useMemo(
    () => openTabs.filter((t) => !attachedTabIds.has(t.id)),
    [openTabs, attachedTabIds]
  );

  const handleAddOpenTab = (tab: EmailOpenTabOption) => {
    setTabPickerOpen(false);
    const newItem: EmailAttachmentItem = {
      id: `tab-${tab.id}-${Date.now()}`,
      kind: 'tab-pdf',
      isPrimary: false,
      isPdf: true,
      name: tab.fileName || 'Document.pdf',
      filePath: tab.filePath ?? null,
      tabId: tab.id,
      tabDirty: tab.isDirty || Boolean(tab.hasIngestedAnnotations),
      workingBytes: tab.pdfBytes,
      savedBytes: null,
      annotations: tab.annotations,
      defaultMeasureSettings: tab.defaultMeasureSettings ?? defaultMeasureSettings,
      originalSizeBytes: tab.pdfBytes.byteLength,
    };
    setAttachments((prev) => [...prev, newItem]);
    if (compressionMode !== 'none') {
      setHasRunCompressionForCurrentConfig(false);
    }
  };

  const handleAddOtherFileClick = async () => {
    if (isCompressing || isStaging) return;
    setTabPickerOpen(false);

    if (desktop?.pickAnyFilesDialog) {
      try {
        const primary = attachments.find((a) => a.isPrimary);
        const picked = await desktop.pickAnyFilesDialog({
          defaultDir: dirnameFromPath(primary?.filePath || docFilePath),
        });
        if (!picked || picked.length === 0) return;

        setAttachments((prev) => {
          const existingPaths = new Set(
            prev
              .map((a) => a.filePath?.trim().toLowerCase())
              .filter((p): p is string => Boolean(p))
          );
          const additions: EmailAttachmentItem[] = [];
          for (const file of picked) {
            const norm = file.path.trim().toLowerCase();
            if (norm && existingPaths.has(norm)) continue;
            if (norm) existingPaths.add(norm);
            const isPdf = file.name.toLowerCase().endsWith('.pdf');
            additions.push({
              id: `ext-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              kind: 'other-file',
              isPrimary: false,
              isPdf,
              name: file.name,
              filePath: file.path,
              originalSizeBytes: Math.max(0, file.sizeBytes || 0),
            });
          }
          if (additions.length > 0 && additions.some((a) => a.isPdf) && compressionMode !== 'none') {
            setHasRunCompressionForCurrentConfig(false);
          }
          return additions.length > 0 ? [...prev, ...additions] : prev;
        });
      } catch (err) {
        console.error('Desktop pickAnyFilesDialog failed:', err);
        setCompressionError('Could not open file picker.');
      }
      return;
    }

    otherFileInputRef.current?.click();
  };

  const handleBrowserOtherFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    e.target.value = '';

    const additions: EmailAttachmentItem[] = [];
    for (const f of files) {
      const isPdf = f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf';
      let bytes: Uint8Array | null = null;
      if (isPdf) {
        try {
          bytes = new Uint8Array(await f.arrayBuffer());
        } catch {
          bytes = null;
        }
      }
      additions.push({
        id: `browser-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        kind: 'other-file',
        isPrimary: false,
        isPdf,
        name: f.name,
        filePath: null,
        workingBytes: bytes,
        originalSizeBytes: f.size,
        browserFile: f,
      });
    }

    if (additions.length > 0) {
      setAttachments((prev) => [...prev, ...additions]);
      if (additions.some((a) => a.isPdf) && compressionMode !== 'none') {
        setHasRunCompressionForCurrentConfig(false);
      }
    }
  };

  const handleRemoveAttachment = (id: string) => {
    if (isCompressing || isStaging || savingAttachmentId !== null) return;
    setAttachments((prev) => prev.filter((item) => item.isPrimary || item.id !== id));
  };

  const handleInlineSaveOpenTab = async (
    item: EmailAttachmentItem,
    mode: 'in-place' | 'save-as'
  ) => {
    if (
      !item.tabId ||
      isCompressing ||
      isStaging ||
      isSavingCopy ||
      savingAttachmentId !== null
    ) {
      return;
    }
    setSavingAttachmentId(item.id);
    setCompressionError(null);
    try {
      const res =
        mode === 'in-place'
          ? await onSaveTabInPlace(item.tabId)
          : await onSaveTabAs(item.tabId);
      if (res.saved) {
        setAttachments((prev) =>
          prev.map((a) =>
            a.id === item.id
              ? {
                  ...a,
                  name: res.fileName || a.name,
                  filePath: res.filePath !== undefined ? res.filePath : a.filePath,
                  tabDirty: false,
                  savedBytes: res.savedBytes ?? a.savedBytes,
                  originalSizeBytes: res.savedBytes
                    ? res.savedBytes.byteLength
                    : a.originalSizeBytes,
                  compressedBytes: null,
                  compressedSizeBytes: null,
                  imagesEvaluated: undefined,
                  imagesCompressed: undefined,
                }
              : a
          )
        );
        setHasRunCompressionForCurrentConfig(false);
      }
    } catch (err) {
      setCompressionError(
        err instanceof Error ? err.message : `Could not save ${item.name}.`
      );
    } finally {
      setSavingAttachmentId(null);
    }
  };

  // Combined size calculations
  const totalOriginalBytes = useMemo(
    () => attachments.reduce((sum, item) => sum + item.originalSizeBytes, 0),
    [attachments]
  );

  const totalEffectiveBytes = useMemo(
    () =>
      attachments.reduce(
        (sum, item) =>
          sum +
          (compressionMode !== 'none' && item.compressedSizeBytes != null
            ? item.compressedSizeBytes
            : item.originalSizeBytes),
        0
      ),
    [attachments, compressionMode]
  );

  const totalSavedPct = useMemo(() => {
    if (totalOriginalBytes <= 0 || totalEffectiveBytes >= totalOriginalBytes) return 0;
    return Math.max(
      0,
      Math.round(((totalOriginalBytes - totalEffectiveBytes) / totalOriginalBytes) * 100)
    );
  }, [totalOriginalBytes, totalEffectiveBytes]);

  const anyPdfCompressed = useMemo(
    () =>
      compressionMode !== 'none' &&
      attachments.some((a) => a.isPdf && a.compressedBytes && a.compressedBytes.byteLength > 0),
    [attachments, compressionMode]
  );

  const hasUncompressedPdfs = useMemo(
    () =>
      compressionMode !== 'none' &&
      attachments.some((a) => a.isPdf && !a.compressedBytes),
    [attachments, compressionMode]
  );

  const sizeSeverity: 'normal' | 'warn' | 'over' =
    totalEffectiveBytes > GMAIL_LIMIT_BYTES
      ? 'over'
      : totalEffectiveBytes > GMAIL_WARN_BYTES
      ? 'warn'
      : 'normal';

  const muteCompressionThreshold = attachments.length > 1 ? 20 * MB : 10 * MB;
  const muteLossyCompressionCards = totalOriginalBytes < muteCompressionThreshold;

  const handleCompressionOptionChange = (updater: () => void) => {
    if (isCompressing || isStaging || isSavingCopy || savingAttachmentId !== null) return;
    updater();
    clearCompressionOutputs();
  };

  // Run compression across all PDF attachments (skipping non-PDF files)
  const handleRunCompression = async (): Promise<EmailAttachmentItem[] | null> => {
    if (compressionMode === 'none' || isCompressing || isStaging) return attachments;

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsCompressing(true);
    setCompressionError(null);
    setCompressionProgress({ current: 0, total: 100, stage: 'Preparing PDFs...' });

    const pdfItems = attachments.filter((a) => a.isPdf);
    const totalPdfs = pdfItems.length;
    const updatedMap = new Map<string, Partial<EmailAttachmentItem>>();

    try {
      for (let i = 0; i < totalPdfs; i++) {
        const item = pdfItems[i];
        let srcBytes = item.workingBytes ?? item.savedBytes ?? null;

        if (!srcBytes && item.filePath && desktop?.readFileFromPath) {
          setCompressionProgress({
            current: Math.round((i / Math.max(1, totalPdfs)) * 100),
            total: 100,
            stage: `Reading ${item.name}...`,
          });
          const loaded = await desktop.readFileFromPath(item.filePath);
          if (loaded?.bytes) {
            srcBytes = loaded.bytes;
          }
        }

        if (!srcBytes) {
          continue;
        }

        const labelPrefix = totalPdfs > 1 ? `[${i + 1}/${totalPdfs}] ${item.name}: ` : '';
        const res = await compressPdfDocument({
          pdfBytes: srcBytes,
          level: compressionMode,
          annotations: item.annotations ?? [],
          defaultMeasureSettings: item.defaultMeasureSettings ?? defaultMeasureSettings,
          grayscale: compressionMode === 'strong' ? grayscale : false,
          removeAttachments: embeddedInspection.count > 0 ? removeEmbeddedAttachments : false,
          signal: controller.signal,
          onProgress: (p) => {
            const overall = Math.round(
              ((i + (p.total > 0 ? p.current / p.total : 0)) / Math.max(1, totalPdfs)) * 100
            );
            setCompressionProgress({
              current: overall,
              total: 100,
              stage: `${labelPrefix}${p.stage}`,
            });
          },
        });

        updatedMap.set(item.id, {
          workingBytes: srcBytes,
          compressedBytes: res.compressedBytes,
          compressedSizeBytes: res.compressedSize,
          imagesEvaluated: res.imagesEvaluated,
          imagesCompressed: res.imagesCompressed,
        });
      }

      const nextAttachments = attachments.map((item) => {
        const patch = updatedMap.get(item.id);
        return patch ? { ...item, ...patch } : item;
      });
      setAttachments(nextAttachments);
      setHasRunCompressionForCurrentConfig(true);
      setCompressionProgress(null);
      return nextAttachments;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        setCompressionProgress(null);
        return null;
      }
      console.error('PDF compression failed:', err);
      setCompressionError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not compress PDF attachment(s).'
      );
      return null;
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setIsCompressing(false);
    }
  };

  const handleCancelCompression = () => {
    abortControllerRef.current?.abort();
  };

  const handleSaveCompressedCopyClick = async () => {
    if (isCompressing || isSavingCopy) return;
    const compressedPdfs = attachments.filter((a) => a.isPdf && a.compressedBytes);
    if (compressedPdfs.length === 0) return;

    setIsSavingCopy(true);
    try {
      for (const item of compressedPdfs) {
        if (!item.compressedBytes) continue;
        await onSaveCompressedCopy(item.compressedBytes, buildCompressedCopyFileName(item.name));
      }
    } finally {
      setIsSavingCopy(false);
    }
  };

  // Stage files for Step 3 (writes compressed/unsaved files into desktop temp email dir)
  const stageAndProceedToStep3 = async (
    itemsToStage: EmailAttachmentItem[],
    options?: { autoCopyToClipboard?: boolean }
  ) => {
    setIsStaging(true);
    setStageError(null);
    setCopiedToClipboard(false);

    try {
      const needsAnyTempFile = itemsToStage.some((item) => {
        const useCompressed = compressionMode !== 'none' && Boolean(item.compressedBytes);
        if (useCompressed) return true;
        if (!item.filePath) return true;
        return false;
      });

      if (needsAnyTempFile && desktop?.clearTempEmailDir) {
        try {
          await desktop.clearTempEmailDir();
        } catch (err) {
          console.warn('clearTempEmailDir warning:', err);
        }
      }

      const staged: StagedEmailFile[] = [];
      const usedTempNames = new Set<string>();

      const makeUniqueTempName = (baseName: string): string => {
        let candidate = baseName;
        const lower = candidate.toLowerCase();
        if (!usedTempNames.has(lower)) {
          usedTempNames.add(lower);
          return candidate;
        }
        const dotIdx = baseName.lastIndexOf('.');
        const stem = dotIdx > 0 ? baseName.slice(0, dotIdx) : baseName;
        const ext = dotIdx > 0 ? baseName.slice(dotIdx) : '';
        let suffix = 2;
        while (usedTempNames.has(`${stem} (${suffix})${ext}`.toLowerCase())) {
          suffix++;
        }
        candidate = `${stem} (${suffix})${ext}`;
        usedTempNames.add(candidate.toLowerCase());
        return candidate;
      };

      for (const item of itemsToStage) {
        const useCompressed =
          compressionMode !== 'none' && item.isPdf && Boolean(item.compressedBytes);

        if (useCompressed && item.compressedBytes) {
          const outName = makeUniqueTempName(item.name);
          let stagedPath: string | null = null;
          if (desktop?.writeTempEmailFile) {
            stagedPath = await desktop.writeTempEmailFile(outName, item.compressedBytes);
          }
          staged.push({
            id: item.id,
            name: outName,
            sizeBytes: item.compressedBytes.byteLength,
            path: stagedPath,
            isTemp: Boolean(stagedPath),
            isCompressed: true,
            isPdf: true,
            bytes: item.compressedBytes,
          });
        } else if (item.filePath) {
          staged.push({
            id: item.id,
            name: item.name,
            sizeBytes: item.originalSizeBytes,
            path: item.filePath,
            isTemp: false,
            isCompressed: false,
            isPdf: item.isPdf,
            bytes: item.savedBytes ?? item.workingBytes ?? null,
            browserFile: item.browserFile,
          });
        } else {
          // Untitled/unsaved or browser-selected file
          let rawBytes = item.savedBytes ?? item.workingBytes ?? null;
          if (!rawBytes && item.browserFile) {
            rawBytes = new Uint8Array(await item.browserFile.arrayBuffer());
          }
          const outName = makeUniqueTempName(item.name);
          let stagedPath: string | null = null;
          if (rawBytes && desktop?.writeTempEmailFile) {
            stagedPath = await desktop.writeTempEmailFile(outName, rawBytes);
          }
          staged.push({
            id: item.id,
            name: outName,
            sizeBytes: rawBytes ? rawBytes.byteLength : item.originalSizeBytes,
            path: stagedPath,
            isTemp: Boolean(stagedPath),
            isCompressed: false,
            isPdf: item.isPdf,
            bytes: rawBytes,
            browserFile: item.browserFile,
          });
        }
      }

      setStagedFiles(staged);
      setStep(3);

      if (options?.autoCopyToClipboard && desktop?.copyFilesToClipboard) {
        const pathsToCopy = staged.map((f) => f.path).filter((p): p is string => Boolean(p));
        if (pathsToCopy.length > 0) {
          try {
            await desktop.copyFilesToClipboard(pathsToCopy);
            setCopiedToClipboard(true);
            onToast?.(
              `Copied ${pathsToCopy.length} file${pathsToCopy.length === 1 ? '' : 's'} to clipboard — press Ctrl+V in your email.`
            );
          } catch (copyErr) {
            console.warn('Auto copyFilesToClipboard warning:', copyErr);
          }
        }
      }
    } catch (err) {
      console.error('Failed to prepare email attachments:', err);
      setStageError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not prepare attachments for email.'
      );
    } finally {
      setIsStaging(false);
    }
  };

  const handleProceedFromStep2 = async () => {
    if (isCompressing || isStaging) return;
    if (compressionMode !== 'none' && (!hasRunCompressionForCurrentConfig || hasUncompressedPdfs)) {
      const compressedList = await handleRunCompression();
      if (!compressedList) return;
      await stageAndProceedToStep3(compressedList);
      return;
    }
    await stageAndProceedToStep3(attachments);
  };

  // Step 3 Delivery Actions
  const readyPaths = useMemo(
    () => stagedFiles.map((f) => f.path).filter((p): p is string => Boolean(p)),
    [stagedFiles]
  );

  const canDesktopCopyFiles = Boolean(desktop?.copyFilesToClipboard && readyPaths.length > 0);
  const canDesktopDragFiles = Boolean(desktop?.startFileDrag && readyPaths.length > 0);

  const handleCopyFilesToClipboard = async () => {
    if (!desktop?.copyFilesToClipboard || readyPaths.length === 0) return;
    setStageError(null);
    try {
      await desktop.copyFilesToClipboard(readyPaths);
      setCopiedToClipboard(true);
      onToast?.(
        `Copied ${readyPaths.length} file${readyPaths.length === 1 ? '' : 's'} to clipboard — press Ctrl+V in your email.`
      );
    } catch (err) {
      console.error('copyFilesToClipboard failed:', err);
      setStageError('Could not copy files to the OS clipboard.');
    }
  };

  const handleStartFileDrag = async () => {
    if (!desktop?.startFileDrag || readyPaths.length === 0) return;
    setStageError(null);
    setIsDraggingOut(true);
    try {
      await desktop.startFileDrag(readyPaths);
    } catch (err) {
      console.error('startFileDrag failed:', err);
      setStageError('Could not start native file drag.');
    } finally {
      setIsDraggingOut(false);
    }
  };

  const handleDragBoxMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || isDraggingOut || !canDesktopDragFiles) return;
    e.preventDefault();

    dragGestureCleanupRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;

    const cleanup = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      if (dragGestureCleanupRef.current === cleanup) {
        dragGestureCleanupRef.current = null;
      }
    };

    const onMouseMove = (mv: MouseEvent) => {
      if (Math.hypot(mv.clientX - startX, mv.clientY - startY) >= 5) {
        cleanup();
        void handleStartFileDrag();
      }
    };

    const onMouseUp = () => {
      cleanup();
    };

    dragGestureCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const handleDownloadStagedFiles = async () => {
    for (const file of stagedFiles) {
      if (file.bytes) {
        triggerFileDownload(
          file.bytes,
          file.name,
          file.isPdf ? 'application/pdf' : 'application/octet-stream'
        );
      } else if (file.browserFile) {
        const bytes = new Uint8Array(await file.browserFile.arrayBuffer());
        triggerFileDownload(
          bytes,
          file.name,
          file.browserFile.type || 'application/octet-stream'
        );
      }
    }
    onToast?.(
      `Downloaded ${stagedFiles.length} file${stagedFiles.length === 1 ? '' : 's'} for email attachment.`
    );
  };

  const canUseWebShare = useMemo(() => {
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false;
    return typeof navigator.canShare === 'function';
  }, []);

  const handleWebShare = async () => {
    if (!canUseWebShare) return;
    try {
      const shareFiles: File[] = [];
      for (const f of stagedFiles) {
        if (f.browserFile) {
          shareFiles.push(f.browserFile);
        } else if (f.bytes) {
          const copy = new Uint8Array(f.bytes.byteLength);
          copy.set(f.bytes);
          shareFiles.push(
            new File([copy.buffer], f.name, {
              type: f.isPdf ? 'application/pdf' : 'application/octet-stream',
            })
          );
        }
      }
      if (shareFiles.length === 0) return;
      if (navigator.canShare && !navigator.canShare({ files: shareFiles })) {
        onToast?.('System file sharing is not supported for these files in this browser.');
        return;
      }
      await navigator.share({
        title: stagedFiles[0]?.name || 'PDF Attachment',
        files: shareFiles,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      console.warn('Web Share failed:', err);
    }
  };

  const handleRequestClose = () => {
    if (step1Busy || isStaging || isSavingCopy || savingAttachmentId !== null) return;
    if (isCompressing) {
      abortControllerRef.current?.abort();
    }
    onClose();
  };

  const progressPct =
    compressionProgress && compressionProgress.total > 0
      ? Math.max(
          0,
          Math.min(100, Math.round((compressionProgress.current / compressionProgress.total) * 100))
        )
      : 0;

  const compressionOptions: Array<{
    id: CompressionSelection;
    title: string;
    badge: string;
    description: string;
  }> = [
    {
      id: 'none',
      title: 'No Compression (Original Quality)',
      badge: 'As-is',
      description: 'Attach files without modifying or compressing PDF images.',
    },
    {
      id: 'lossless',
      title: 'Lossless (Uneditable Copy)',
      badge: '0% visual loss',
      description:
        'Flattens annotations & form fields, strips editable .hez project data, thumbnails & private app data.',
    },
    {
      id: 'basic',
      title: 'Basic Compression',
      badge: 'Recommended',
      description:
        'Downsamples images above 190 ppi to 175 ppi (High JPEG); best for emailing.',
    },
    {
      id: 'strong',
      title: 'Strong Compression',
      badge: 'Smallest file',
      description:
        'Downsamples images above 150 ppi to 125 ppi (Medium JPEG) for smaller files.',
    },
  ];

  const stagedTotalBytes = useMemo(
    () => stagedFiles.reduce((sum, f) => sum + f.sizeBytes, 0),
    [stagedFiles]
  );

  const primaryAttachment = attachments.find((a) => a.isPrimary) ?? attachments[0];

  return (
    <OverlayPortal id="email-compress-modal">
      {({ zIndex, bringToFront }) => (
        <div
          onPointerDownCapture={bringToFront}
          style={{ zIndex: Math.max(zIndex, OVERLAY_TIER_Z.BASE) }}
          className="fixed inset-0 bg-slate-900/45 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="hez-email-compress-title"
            className="w-full max-w-xl max-h-[90vh] bg-white rounded-xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden"
          >
            {/* Header */}
            <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50">
              <div className="flex items-center gap-2 min-w-0">
                <Mail className="w-4 h-4 text-blue-600 shrink-0" />
                <h3
                  id="hez-email-compress-title"
                  className="text-sm font-semibold text-slate-900 truncate"
                >
                  Email &amp; Compress PDF
                </h3>
              </div>
              <button
                type="button"
                disabled={step1Busy || isStaging || isSavingCopy}
                onClick={handleRequestClose}
                aria-label="Close Email & Compress PDF modal"
                className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-200/70 transition-colors disabled:opacity-40 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* 3-Step Indicator Bar */}
            <div className="shrink-0 grid grid-cols-3 border-b border-slate-200 bg-slate-50/60 text-[11px]">
              {[
                { num: 1 as ModalStep, label: '1. Save & Scope' },
                { num: 2 as ModalStep, label: '2. Attachments & Compress' },
                { num: 3 as ModalStep, label: '3. Attach to Email' },
              ].map((s) => {
                const isCurrent = step === s.num;
                const isDone = step > s.num;
                const canJumpBack =
                  s.num < step && !step1Busy && !isCompressing && !isStaging && !isSavingCopy;
                return (
                  <button
                    key={s.num}
                    type="button"
                    disabled={!canJumpBack}
                    onClick={() => {
                      if (canJumpBack) setStep(s.num);
                    }}
                    className={`flex items-center justify-center gap-1.5 py-2 px-2 border-b-2 transition-colors ${
                      isCurrent
                        ? 'border-blue-600 text-blue-700 font-semibold bg-white'
                        : isDone
                        ? 'border-emerald-500 text-emerald-700 font-medium hover:bg-slate-100/80 cursor-pointer'
                        : 'border-transparent text-slate-400 font-medium cursor-default'
                    }`}
                  >
                    {isDone && <Check className="w-3 h-3 text-emerald-600 shrink-0" />}
                    <span className="truncate">{s.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
              {/* ============================================================ */}
              {/* STEP 1 — SAVE & SCOPE CHECK                                  */}
              {/* ============================================================ */}
              {step === 1 && (
                <div className="space-y-4">
                  {/* Current File & Right-Scrolled Path Bar */}
                  <div className="rounded-lg border border-slate-200 bg-slate-50/80 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <FileText className="w-4 h-4 text-blue-600 shrink-0" />
                        <span
                          className="text-xs font-semibold text-slate-900 truncate"
                          title={docFileName}
                        >
                          {docFileName}
                        </span>
                      </div>
                      <span className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                        {numPages} {numPages === 1 ? 'page' : 'pages'} ·{' '}
                        {formatCompactFileSize(primaryAttachment.originalSizeBytes)}
                      </span>
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[10px] font-medium text-slate-500 uppercase tracking-wider">
                        <span>File Location</span>
                        {docFilePath && (
                          <span className="normal-case tracking-normal text-slate-400">
                            Scroll left to view root drive
                          </span>
                        )}
                      </div>
                      <div
                        ref={pathScrollRef}
                        title={displayPath}
                        aria-label="Current PDF folder path"
                        className="w-full overflow-x-auto whitespace-nowrap rounded-md border border-slate-200 bg-white px-2.5 py-1.5"
                      >
                        <span className="inline-block min-w-full text-right font-mono text-[11px] text-slate-700 select-all">
                          {docFilePath || `${docFileName} (Not yet saved to disk)`}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Save Check Callout */}
                  {needsSaveInStep1 ? (
                    <div className="rounded-lg border border-amber-300 bg-amber-50/80 p-3.5 space-y-3">
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <div className="space-y-1 min-w-0">
                          <p className="text-xs font-semibold text-amber-950 leading-snug">
                            This PDF has unsaved changes — save so your attachment matches what you
                            see.
                          </p>
                          <p className="text-[11px] text-amber-800/90 leading-snug">
                            {docIsUntitled
                              ? 'This document does not have a saved file location yet.'
                              : docHasIngested && !docIsDirty
                              ? 'Editable annotations were loaded from this PDF and should be saved before sending.'
                              : 'Save your latest edits before attaching or compressing.'}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        {docCanSaveInPlace && (
                          <button
                            type="button"
                            disabled={step1Busy}
                            onClick={() => void handleStep1Save()}
                            className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shadow-xs transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            {step1Busy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Save className="w-3.5 h-3.5" />
                            )}
                            <span>Save</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={step1Busy}
                          onClick={() => void handleStep1SaveAs()}
                          className={`flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors disabled:opacity-50 cursor-pointer ${
                            docCanSaveInPlace
                              ? 'text-slate-800 bg-white hover:bg-slate-100 border border-slate-300'
                              : 'text-white bg-blue-600 hover:bg-blue-700 shadow-xs'
                          }`}
                        >
                          {step1Busy && !docCanSaveInPlace ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <FolderOpen className="w-3.5 h-3.5" />
                          )}
                          <span>Save As...</span>
                        </button>
                        <button
                          type="button"
                          disabled={step1Busy}
                          onClick={handleStep1Continue}
                          className="ml-auto text-[11px] font-medium text-amber-900/80 hover:text-amber-950 underline underline-offset-2 disabled:opacity-40 cursor-pointer"
                        >
                          Continue without saving
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3.5 space-y-3">
                      <div className="flex items-start gap-2.5">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                        <p className="text-xs font-medium text-emerald-950 leading-snug">
                          File is saved with no unsaved changes (optional). Are you happy with the
                          filename and location?
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={step1Busy}
                          onClick={handleStep1Continue}
                          className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shadow-xs transition-colors disabled:opacity-50 cursor-pointer"
                        >
                          <span>Continue</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={step1Busy}
                          onClick={() => void handleStep1SaveAs()}
                          className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md transition-colors disabled:opacity-50 cursor-pointer"
                        >
                          {step1Busy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <FolderOpen className="w-3.5 h-3.5" />
                          )}
                          <span>Save As...</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Quick Scope Option: Send Current Page Only */}
                  <div className="rounded-lg border border-slate-200 bg-white p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-xs font-semibold text-slate-900">
                        Only need to email one page?
                      </div>
                      <p className="text-[11px] text-slate-500 leading-snug">
                        Extracts Page {currentPage} with markups, opens Save As prefilled as{' '}
                        <span
                          className="font-mono text-slate-700"
                          title={smartSinglePageFileName}
                        >
                          {smartSinglePageFileName}
                        </span>
                        , and attaches it automatically.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={step1Busy}
                      onClick={() => void handleStep1SendCurrentPageOnly()}
                      className="shrink-0 flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      {step1Busy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <FileOutput className="w-3.5 h-3.5" />
                      )}
                      <span>Send Current Page Only (Page {currentPage})</span>
                    </button>
                  </div>

                  {step1Error && (
                    <div className="flex items-start gap-2 p-2.5 rounded-md border border-red-200 bg-red-50 text-xs text-red-800">
                      <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <span>{step1Error}</span>
                    </div>
                  )}
                </div>
              )}

              {/* ============================================================ */}
              {/* STEP 2 — ATTACHMENTS & COMPRESSION                           */}
              {/* ============================================================ */}
              {step === 2 && (
                <div className="space-y-4">
                  {/* Attachment List Section */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="text-xs font-semibold text-slate-800">
                        Attachments ({attachments.length})
                      </div>
                      <div className="flex items-center gap-1.5">
                        {/* Add Open Tab dropdown */}
                        <div ref={tabPickerRef} className="relative">
                          <button
                            type="button"
                            disabled={isCompressing || isStaging || availableOpenTabs.length === 0}
                            onClick={() => setTabPickerOpen((v) => !v)}
                            title={
                              availableOpenTabs.length === 0
                                ? 'No other open PDF tabs available to add'
                                : 'Bundle another open HezPDF tab into this email'
                            }
                            className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md transition-colors disabled:opacity-45 disabled:pointer-events-none cursor-pointer"
                          >
                            <Plus className="w-3 h-3 text-blue-600" />
                            <span>Add Open Tab...</span>
                          </button>

                          {tabPickerOpen && availableOpenTabs.length > 0 && (
                            <div className="absolute right-0 mt-1 w-72 max-h-56 overflow-y-auto bg-white border border-slate-200 rounded-lg shadow-lg z-30 py-1">
                              <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 border-b border-slate-100">
                                Open HezPDF Tabs
                              </div>
                              {availableOpenTabs.map((tab) => (
                                <button
                                  key={tab.id}
                                  type="button"
                                  onClick={() => handleAddOpenTab(tab)}
                                  className="w-full text-left px-2.5 py-1.5 hover:bg-blue-50 flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer"
                                >
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <FileText className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                                    <span className="truncate font-medium text-slate-800">
                                      {tab.fileName}
                                    </span>
                                    {tab.isDirty && (
                                      <span
                                        title="Tab has unsaved edits"
                                        className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0"
                                      />
                                    )}
                                  </div>
                                  <span className="font-mono tabular-nums text-[10px] text-slate-500 shrink-0">
                                    {formatCompactFileSize(tab.pdfBytes.byteLength)}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Add Other File */}
                        <button
                          type="button"
                          disabled={isCompressing || isStaging}
                          onClick={() => void handleAddOtherFileClick()}
                          className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md transition-colors disabled:opacity-45 cursor-pointer"
                        >
                          <Paperclip className="w-3 h-3 text-slate-600" />
                          <span>Add Other File...</span>
                        </button>
                        <input
                          ref={otherFileInputRef}
                          type="file"
                          multiple
                          className="hidden"
                          onChange={(e) => void handleBrowserOtherFilesSelected(e)}
                        />
                      </div>
                    </div>

                    <div className="rounded-lg border border-slate-200 divide-y divide-slate-100 bg-white overflow-hidden">
                      {attachments.map((item) => {
                        const showCompressed =
                          compressionMode !== 'none' && item.compressedSizeBytes != null;
                        const itemSavedPct =
                          showCompressed &&
                          item.originalSizeBytes > 0 &&
                          item.compressedSizeBytes! < item.originalSizeBytes
                            ? Math.round(
                                ((item.originalSizeBytes - item.compressedSizeBytes!) /
                                  item.originalSizeBytes) *
                                  100
                              )
                            : 0;

                        const isSavingThisRow = savingAttachmentId === item.id;
                        const rowActionBusy =
                          isCompressing || isStaging || isSavingCopy || savingAttachmentId !== null;

                        return (
                          <div
                            key={item.id}
                            className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              {item.isPdf ? (
                                <FileText className="w-4 h-4 text-blue-600 shrink-0" />
                              ) : (
                                <FileIcon className="w-4 h-4 text-slate-400 shrink-0" />
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                                  <span
                                    className="font-medium text-slate-900 truncate max-w-full"
                                    title={item.filePath || item.name}
                                  >
                                    {item.name}
                                  </span>
                                  {item.isPrimary && (
                                    <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 text-[10px] font-semibold shrink-0">
                                      {item.isSinglePageExtract && item.extractedPageNumber
                                        ? `Page ${item.extractedPageNumber} only`
                                        : 'Primary'}
                                    </span>
                                  )}
                                  {item.kind === 'tab-pdf' && (
                                    <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-medium shrink-0">
                                      Open tab
                                    </span>
                                  )}
                                  {item.kind === 'tab-pdf' && item.tabDirty && item.tabId && (
                                    <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-semibold shrink-0">
                                      Unsaved
                                    </span>
                                  )}
                                  {!item.isPdf && (
                                    <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[10px] font-medium shrink-0">
                                      Non-PDF
                                    </span>
                                  )}
                                </div>
                                {item.kind === 'tab-pdf' && item.tabDirty && item.tabId && (
                                  <div className="mt-1 flex items-center gap-1.5">
                                    {item.filePath && (
                                      <button
                                        type="button"
                                        disabled={rowActionBusy}
                                        onClick={() => void handleInlineSaveOpenTab(item, 'in-place')}
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-[10px] font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                                      >
                                        {isSavingThisRow ? (
                                          <Loader2 className="w-2.5 h-2.5 animate-spin" />
                                        ) : (
                                          <Save className="w-2.5 h-2.5" />
                                        )}
                                        <span>Save</span>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      disabled={rowActionBusy}
                                      onClick={() => void handleInlineSaveOpenTab(item, 'save-as')}
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-[10px] font-medium transition-colors disabled:opacity-50 cursor-pointer"
                                    >
                                      {isSavingThisRow && !item.filePath ? (
                                        <Loader2 className="w-2.5 h-2.5 animate-spin" />
                                      ) : null}
                                      <span>Save As...</span>
                                    </button>
                                  </div>
                                )}
                                {!item.isPdf && compressionMode !== 'none' && (
                                  <div className="text-[10px] text-slate-400">
                                    Skipped by PDF compression (counted in total size)
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              {showCompressed ? (
                                <div className="flex items-center gap-1.5 font-mono tabular-nums text-[11px]">
                                  <span className="text-slate-400 line-through">
                                    {formatCompactFileSize(item.originalSizeBytes)}
                                  </span>
                                  <span className="text-emerald-700 font-semibold">
                                    {formatCompactFileSize(item.compressedSizeBytes!)}
                                  </span>
                                  {itemSavedPct > 0 && (
                                    <span className="text-[10px] text-emerald-700 bg-emerald-50 border border-emerald-200 px-1 rounded">
                                      -{itemSavedPct}%
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <span className="font-mono tabular-nums text-[11px] text-slate-600">
                                  {formatCompactFileSize(item.originalSizeBytes)}
                                </span>
                              )}

                              {!item.isPrimary && (
                                <button
                                  type="button"
                                  disabled={rowActionBusy}
                                  onClick={() => handleRemoveAttachment(item.id)}
                                  title={`Remove ${item.name}`}
                                  aria-label={`Remove ${item.name}`}
                                  className="p-0.5 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors disabled:opacity-40 cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Combined Size & Gmail Limit Note */}
                    <div
                      className={`rounded-lg border px-3 py-2.5 space-y-1 transition-colors ${
                        sizeSeverity === 'over'
                          ? 'border-red-300 bg-red-50 text-red-900'
                          : sizeSeverity === 'warn'
                          ? 'border-amber-300 bg-amber-50 text-amber-950'
                          : anyPdfCompressed
                          ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
                          : 'border-slate-200 bg-slate-50 text-slate-800'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="flex items-center gap-1.5 font-semibold">
                          {sizeSeverity !== 'normal' && (
                            <AlertTriangle
                              className={`w-3.5 h-3.5 shrink-0 ${
                                sizeSeverity === 'over' ? 'text-red-600' : 'text-amber-600'
                              }`}
                            />
                          )}
                          <span>Combined Attachment Size</span>
                        </span>
                        <span
                          className={`font-mono font-semibold tabular-nums ${
                            sizeSeverity === 'over'
                              ? 'text-red-700'
                              : sizeSeverity === 'warn'
                              ? 'text-amber-800'
                              : anyPdfCompressed
                              ? 'text-emerald-800'
                              : 'text-slate-900'
                          }`}
                        >
                          {anyPdfCompressed && totalSavedPct > 0
                            ? `${formatCompactFileSize(totalOriginalBytes)} → ${formatCompactFileSize(totalEffectiveBytes)} (Saved ${totalSavedPct}%)`
                            : formatCompactFileSize(totalEffectiveBytes)}
                        </span>
                      </div>
                      <p
                        className={`text-[11px] leading-snug ${
                          sizeSeverity === 'over'
                            ? 'text-red-800'
                            : sizeSeverity === 'warn'
                            ? 'text-amber-900/90'
                            : 'text-slate-600'
                        }`}
                      >
                        Note: Gmail&apos;s 25 MB attachment limit applies to the combined size of
                        all attachments (email encoding adds overhead, so keeping the total under 20
                        MB is recommended).
                      </p>
                    </div>
                  </div>

                  {/* PDF Compression Level Selector */}
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-slate-800">
                      PDF Compression
                    </label>
                    <div className="space-y-1.5">
                      {compressionOptions.map((opt) => {
                        const selected = compressionMode === opt.id;
                        const isMutedCard =
                          muteLossyCompressionCards && (opt.id === 'basic' || opt.id === 'strong');
                        const controlsDisabled =
                          isCompressing || isStaging || isSavingCopy || savingAttachmentId !== null;
                        return (
                          <div
                            key={opt.id}
                            onClick={() =>
                              handleCompressionOptionChange(() => setCompressionMode(opt.id))
                            }
                            className={`rounded-lg border p-2.5 transition-all ${
                              controlsDisabled
                                ? 'opacity-70 cursor-not-allowed'
                                : 'cursor-pointer'
                            } ${
                              selected
                                ? 'border-blue-500 bg-blue-50/50'
                                : isMutedCard
                                ? 'border-slate-200 bg-slate-50/80 opacity-55 hover:opacity-75'
                                : 'border-slate-200 bg-white hover:bg-slate-50'
                            }`}
                          >
                            <label className="flex items-start gap-2.5 cursor-pointer">
                              <input
                                type="radio"
                                name="hez-email-compress-level"
                                checked={selected}
                                disabled={controlsDisabled}
                                onChange={() =>
                                  handleCompressionOptionChange(() => setCompressionMode(opt.id))
                                }
                                className="mt-0.5 accent-blue-600 shrink-0"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs font-semibold text-slate-900">
                                    {opt.title}
                                  </span>
                                  <span
                                    className={`text-[10px] font-medium px-1.5 py-0.5 rounded shrink-0 ${
                                      selected
                                        ? 'bg-blue-100 text-blue-800'
                                        : 'bg-slate-100 text-slate-600'
                                    }`}
                                  >
                                    {opt.badge}
                                  </span>
                                </div>
                                <p className="text-[11px] text-slate-600 mt-0.5 leading-snug">
                                  {opt.description}
                                </p>
                              </div>
                            </label>

                            {opt.id === 'strong' && selected && (
                              <div
                                onClick={(e) => e.stopPropagation()}
                                className="mt-2 pt-2 pl-6 border-t border-blue-200/70"
                              >
                                <label className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={grayscale}
                                    disabled={isCompressing || isStaging || isSavingCopy}
                                    onChange={(e) =>
                                      handleCompressionOptionChange(() =>
                                        setGrayscale(e.target.checked)
                                      )
                                    }
                                    className="accent-blue-600"
                                  />
                                  <span className="font-medium">Convert images to Grayscale</span>
                                </label>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Conditional Embedded Attachments Removal */}
                  {embeddedInspection.count > 0 && compressionMode !== 'none' && (
                    <div className="p-2.5 rounded-md border border-slate-200 bg-slate-50/70">
                      <label className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={removeEmbeddedAttachments}
                          disabled={isCompressing || isStaging || isSavingCopy}
                          onChange={(e) =>
                            handleCompressionOptionChange(() =>
                              setRemoveEmbeddedAttachments(e.target.checked)
                            )
                          }
                          className="accent-blue-600 shrink-0"
                        />
                        <Paperclip className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span className="font-medium">
                          Remove embedded PDF file attachments ({embeddedInspection.count} file(s) ·{' '}
                          {formatAttachmentSizeMb(embeddedInspection.totalBytes)} MB)
                        </span>
                      </label>
                    </div>
                  )}

                  {/* Compression Progress Bar */}
                  {isCompressing && (
                    <div className="p-3 rounded-md border border-blue-200 bg-blue-50/50 space-y-2">
                      <div className="flex items-center justify-between text-xs text-slate-700">
                        <span className="flex items-center gap-1.5 font-medium truncate">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600 shrink-0" />
                          <span className="truncate">
                            {compressionProgress?.stage || 'Compressing PDF...'}
                          </span>
                        </span>
                        <span className="font-mono tabular-nums text-[11px] text-slate-500 ml-2 shrink-0">
                          {progressPct}%
                        </span>
                      </div>
                      <div className="w-full h-1.5 bg-blue-100 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-blue-600 rounded-full transition-all duration-150"
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Compression Summary Banner */}
                  {anyPdfCompressed && !isCompressing && (
                    <div className="p-3 rounded-lg border border-emerald-200 bg-emerald-50/70 flex items-center justify-between gap-3 flex-wrap">
                      <div className="flex items-center gap-2 min-w-0">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        <div className="text-xs text-emerald-950">
                          <span className="font-semibold">Compression complete</span> — your
                          original master PDF remains unchanged.
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={isSavingCopy || isStaging}
                        onClick={() => void handleSaveCompressedCopyClick()}
                        className="shrink-0 flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold text-emerald-800 bg-white hover:bg-emerald-50 border border-emerald-300 rounded-md transition-colors disabled:opacity-50 cursor-pointer"
                      >
                        {isSavingCopy ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Save className="w-3 h-3" />
                        )}
                        <span>Save Compressed Copy...</span>
                      </button>
                    </div>
                  )}

                  {(compressionError || stageError) && (
                    <div className="flex items-start gap-2 p-2.5 rounded-md border border-red-200 bg-red-50 text-xs text-red-800">
                      <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <span>{compressionError || stageError}</span>
                    </div>
                  )}
                </div>
              )}

              {/* ============================================================ */}
              {/* STEP 3 — ATTACH TO EMAIL                                     */}
              {/* ============================================================ */}
              {step === 3 && (
                <div className="space-y-4">
                  {/* Ready Files Summary */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-800">
                        Ready to Attach ({stagedFiles.length}{' '}
                        {stagedFiles.length === 1 ? 'file' : 'files'})
                      </span>
                      <span
                        className={`font-mono font-semibold tabular-nums ${
                          stagedTotalBytes > GMAIL_LIMIT_BYTES
                            ? 'text-red-700'
                            : stagedTotalBytes > GMAIL_WARN_BYTES
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                        }`}
                      >
                        Total: {formatCompactFileSize(stagedTotalBytes)}
                      </span>
                    </div>

                    <div className="rounded-lg border border-slate-200 divide-y divide-slate-100 bg-slate-50/50 overflow-hidden">
                      {stagedFiles.map((f) => (
                        <div
                          key={f.id}
                          className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {f.isPdf ? (
                              <FileText className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                            ) : (
                              <FileIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            )}
                            <span
                              className="font-medium text-slate-900 truncate"
                              title={f.path || f.name}
                            >
                              {f.name}
                            </span>
                            {f.isCompressed && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-semibold shrink-0">
                                Compressed
                              </span>
                            )}
                          </div>
                          <span className="font-mono tabular-nums text-[11px] text-slate-600 shrink-0">
                            {formatCompactFileSize(f.sizeBytes)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Desktop Delivery Actions */}
                  {canDesktopCopyFiles || canDesktopDragFiles ? (
                    <div className="space-y-3">
                      {canDesktopCopyFiles && (
                        <button
                          type="button"
                          onClick={() => void handleCopyFilesToClipboard()}
                          className={`w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold transition-colors shadow-xs cursor-pointer ${
                            copiedToClipboard
                              ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                              : 'bg-blue-600 hover:bg-blue-700 text-white'
                          }`}
                        >
                          {copiedToClipboard ? (
                            <>
                              <Check className="w-4 h-4 shrink-0" />
                              <span>
                                Copied to Clipboard — Switch to Gmail/Outlook &amp; Press Ctrl+V
                              </span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-4 h-4 shrink-0" />
                              <span>
                                Copy {stagedFiles.length === 1 ? 'File' : `${stagedFiles.length} Files`} to
                                Clipboard (Ctrl+V in Email)
                              </span>
                            </>
                          )}
                        </button>
                      )}

                      {canDesktopDragFiles && (
                        <div
                          onMouseDown={handleDragBoxMouseDown}
                          className={`rounded-lg border-2 border-dashed p-4 text-center select-none transition-colors ${
                            isDraggingOut
                              ? 'border-blue-500 bg-blue-50/80 cursor-grabbing'
                              : 'border-slate-300 bg-slate-50/70 hover:border-blue-400 hover:bg-blue-50/40 cursor-grab'
                          }`}
                        >
                          <div className="flex flex-col items-center gap-1.5">
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                              <GripVertical className="w-4 h-4 text-slate-400" />
                              <Mail className="w-4 h-4 text-blue-600" />
                              <span>
                                Drag {stagedFiles.length === 1 ? 'this file' : `these ${stagedFiles.length} files`} into your
                                email window
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500">
                              Click and drag directly onto Gmail, Outlook, or any compose window to
                              attach.
                            </p>
                          </div>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        {anyPdfCompressed && (
                          <button
                            type="button"
                            disabled={isSavingCopy}
                            onClick={() => void handleSaveCompressedCopyClick()}
                            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            {isSavingCopy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Save className="w-3.5 h-3.5" />
                            )}
                            <span>Save Compressed Copy...</span>
                          </button>
                        )}
                        {desktop?.revealInExplorer &&
                          stagedFiles.length === 1 &&
                          stagedFiles[0].path &&
                          !stagedFiles[0].isTemp && (
                            <button
                              type="button"
                              onClick={() => void desktop.revealInExplorer?.(stagedFiles[0].path!)}
                              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md transition-colors cursor-pointer"
                            >
                              <FolderOpen className="w-3.5 h-3.5" />
                              <span>Reveal in Folder</span>
                            </button>
                          )}
                      </div>
                    </div>
                  ) : (
                    /* Browser Fallback Actions */
                    <div className="space-y-3">
                      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-600 leading-snug">
                        Direct file clipboard copy and drag-out to desktop email apps are enabled
                        in the HezPDF desktop app. Download your ready file(s) below to attach them
                        in your email client.
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleDownloadStagedFiles()}
                          className="flex-1 flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shadow-xs transition-colors cursor-pointer"
                        >
                          <Download className="w-4 h-4" />
                          <span>
                            Download Ready {stagedFiles.length === 1 ? 'File' : `Files (${stagedFiles.length})`}
                          </span>
                        </button>

                        {canUseWebShare && (
                          <button
                            type="button"
                            onClick={() => void handleWebShare()}
                            className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md transition-colors cursor-pointer"
                          >
                            <Share2 className="w-3.5 h-3.5" />
                            <span>Share...</span>
                          </button>
                        )}
                      </div>

                      {anyPdfCompressed && (
                        <button
                          type="button"
                          disabled={isSavingCopy}
                          onClick={() => void handleSaveCompressedCopyClick()}
                          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md transition-colors disabled:opacity-50 cursor-pointer"
                        >
                          {isSavingCopy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Save className="w-3.5 h-3.5" />
                          )}
                          <span>Save Compressed Copy...</span>
                        </button>
                      )}
                    </div>
                  )}

                  {stageError && (
                    <div className="flex items-start gap-2 p-2.5 rounded-md border border-red-200 bg-red-50 text-xs text-red-800">
                      <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <span>{stageError}</span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-t border-slate-200 bg-slate-50/80">
              {step === 1 ? (
                <>
                  <span className="text-[11px] text-slate-500">
                    Step 1 of 3 · Confirm file location and scope
                  </span>
                  <button
                    type="button"
                    disabled={step1Busy}
                    onClick={handleRequestClose}
                    className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-200/70 rounded-md transition-colors disabled:opacity-40 cursor-pointer"
                  >
                    Cancel
                  </button>
                </>
              ) : step === 2 ? (
                <>
                  <button
                    type="button"
                    disabled={isCompressing || isStaging || isSavingCopy || savingAttachmentId !== null}
                    onClick={() => setStep(1)}
                    className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-200/70 rounded-md transition-colors disabled:opacity-40 cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Back</span>
                  </button>
                  <div className="flex items-center gap-2">
                    {isCompressing ? (
                      <button
                        type="button"
                        onClick={handleCancelCompression}
                        className="px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-200 hover:bg-slate-300 rounded-md cursor-pointer"
                      >
                        Cancel Compression
                      </button>
                    ) : (
                      <>
                        {compressionMode !== 'none' &&
                          (!hasRunCompressionForCurrentConfig || hasUncompressedPdfs) && (
                            <button
                              type="button"
                              disabled={isStaging || isSavingCopy || savingAttachmentId !== null}
                              onClick={() => void handleRunCompression()}
                              className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors disabled:opacity-40 cursor-pointer"
                            >
                              <Minimize2 className="w-3.5 h-3.5" />
                              <span>Compress Preview</span>
                            </button>
                          )}
                        <button
                          type="button"
                          disabled={isStaging || isSavingCopy || savingAttachmentId !== null}
                          onClick={() => void handleProceedFromStep2()}
                          className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md shadow-xs transition-colors disabled:opacity-40 cursor-pointer"
                        >
                          {isStaging ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : null}
                          <span>
                            {compressionMode !== 'none' &&
                            (!hasRunCompressionForCurrentConfig || hasUncompressedPdfs)
                              ? 'Compress & Continue'
                              : 'Next: Attach to Email'}
                          </span>
                          {!isStaging && <ArrowRight className="w-3.5 h-3.5" />}
                        </button>
                      </>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={isSavingCopy}
                    onClick={() => setStep(2)}
                    className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-200/70 rounded-md transition-colors disabled:opacity-40 cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Back</span>
                  </button>
                  <button
                    type="button"
                    disabled={isSavingCopy}
                    onClick={handleRequestClose}
                    className="px-4 py-1.5 text-xs font-semibold text-white bg-slate-800 hover:bg-slate-900 rounded-md transition-colors disabled:opacity-40 cursor-pointer"
                  >
                    Done
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </OverlayPortal>
  );
};
