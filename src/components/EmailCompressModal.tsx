import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  FastForward,
  File as FileIcon,
  FileText,
  FolderOpen,
  GripVertical,
  HelpCircle,
  Layers,
  Loader2,
  Mail,
  Paperclip,
  Plus,
  Save,
  Share2,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type { MeasureSettings, OcrResultBlock, PageQueue, PdfAnnotation } from '../types/pdf';
import type { BlueprintSheetMeta } from '../utils/blueprintSheetIndex';
import { dirnameFromPath, getDesktopBridge } from '../utils/desktopBridge';
import {
  type PdfCompressionLevel,
  type PdfCompressionResult,
  compressPdfDocument,
} from '../utils/pdfCompression';
import { parsePageRange } from '../utils/pdfOperations';
import { buildSmartExtractFilename } from '../utils/splitPdfExport';
import { OVERLAY_TIER_Z, OverlayPortal } from '../utils/uiStacking';

const MB = 1024 * 1024;
const TINY_FILE_THRESHOLD_BYTES = 5 * 1024; // 5 KB
const OVER_LIMIT_BYTES = 20 * MB;
const PROBABLE_LIMIT_BYTES = 25 * MB;
const NON_PDF_DOMINANT_PDF_CAP_BYTES = 5 * MB;
const FAST_LOSSLESS_THRESHOLD_MS = 450;

type WizardStep = 1 | 2 | 3 | 4 | 'final';
type ScopeKind = 'all' | 'current' | 'queue' | 'custom';
type CompressionChoice = 'lossless' | 'basic' | 'strong' | 'cloud';
type FinalStepEntrySource = 'normal' | 'fast-track';

export interface EmailOpenTabOption {
  id: string;
  fileName: string;
  filePath?: string | null;
  pdfBytes: Uint8Array;
  annotations: PdfAnnotation[];
  defaultMeasureSettings?: MeasureSettings;
  currentPage: number;
  numPages: number;
  pageQueues: PageQueue[];
  activePageQueueId?: string | null;
  isDirty: boolean;
  hasIngestedAnnotations?: boolean;
  isBlueprintMode?: boolean;
  sheetMetaByPage?: Map<number, BlueprintSheetMeta> | null;
  pdfDocRevision?: number;
  ocrBlocks?: OcrResultBlock[];
}

export interface EmailSaveActionResult {
  saved: boolean;
  fileName?: string;
  filePath?: string | null;
  savedBytes?: Uint8Array | null;
  error?: string;
}

export interface EmailExtractedSaveResult {
  saved: boolean;
  fileName: string;
  filePath?: string | null;
  extractedWorkingBytes: Uint8Array;
  savedPdfBytes: Uint8Array;
  remappedAnnotations: PdfAnnotation[];
  pages: number[];
}

export interface EmailScopeBytesResult {
  workingBytes: Uint8Array;
  exportBytes: Uint8Array;
  remappedAnnotations: PdfAnnotation[];
  defaultMeasureSettings?: MeasureSettings;
}

export interface EmailCompressModalProps {
  isVisible?: boolean;
  activeTabId: string;
  fileName: string;
  filePath?: string | null;
  sourcePdfBytes: Uint8Array;
  annotations: PdfAnnotation[];
  defaultMeasureSettings?: MeasureSettings;
  currentPage: number;
  numPages: number;
  pageQueues: PageQueue[];
  activePageQueueId?: string | null;
  isDirty: boolean;
  isUntitled: boolean;
  hasIngestedAnnotations: boolean;
  canSaveInPlace: boolean;
  openTabs: EmailOpenTabOption[];
  isBlueprintMode: boolean;
  sheetMetaByPage?: Map<number, BlueprintSheetMeta> | null;
  pdfDocRevision: number;
  ocrBlocks: OcrResultBlock[];
  onBuildScopeBytes: (params: {
    tabId: string;
    pages: number[] | 'all';
    outFileName: string;
  }) => Promise<EmailScopeBytesResult | null>;
  onSaveAllPages: (params: {
    tabId: string;
    mode: 'save-in-place' | 'save-as' | 'rename' | 'save-copy' | 'save-to-path';
    targetName: string;
    targetDir?: string;
    targetPath?: string;
  }) => Promise<EmailSaveActionResult>;
  onSaveExtractedPages: (params: {
    tabId: string;
    pages: number[];
    mode: 'save-as' | 'save-to-dir' | 'save-to-path';
    targetName: string;
    targetDir?: string;
    targetPath?: string;
  }) => Promise<EmailExtractedSaveResult | null>;
  onSaveCompressedCopy: (
    compressedBytes: Uint8Array,
    suggestedFileName: string,
    defaultDir?: string
  ) => Promise<boolean>;
  onClose: () => void;
  onToast?: (message: string) => void;
}

interface TargetDocDescriptor {
  tabId: string;
  isPrimary: boolean;
  originalFileName: string;
  originalFilePath: string | null;
  pdfBytes: Uint8Array;
  annotations: PdfAnnotation[];
  defaultMeasureSettings?: MeasureSettings;
  currentPage: number;
  numPages: number;
  pageQueues: PageQueue[];
  activePageQueueId?: string | null;
  isDirty: boolean;
  hasIngestedAnnotations: boolean;
  isBlueprintMode: boolean;
  sheetMetaByPage?: Map<number, BlueprintSheetMeta> | null;
  pdfDocRevision: number;
  ocrBlocks: OcrResultBlock[];
}

interface ScopeSelection {
  kind: ScopeKind;
  pages: number[] | 'all';
  label: string;
  queueName?: string;
}

interface ConfiguredAttachment {
  id: string;
  isPrimary: boolean;
  isPdf: boolean;
  kind: 'primary-pdf' | 'tab-pdf' | 'other-file';
  tabId?: string;
  name: string;
  /** The user's real saved disk path (never a temp path), or null if unsaved/browser */
  savedPath: string | null;
  /** Optional saved folder if known */
  savedDir: string | null;
  scope?: ScopeSelection;
  workingBytes?: Uint8Array | null;
  savedBytes?: Uint8Array | null;
  annotations?: PdfAnnotation[];
  defaultMeasureSettings?: MeasureSettings;
  originalSizeBytes: number;
  browserFile?: File;
}

interface CompressionVariantRecord {
  status: 'idle' | 'running' | 'done' | 'error';
  resultsByAttachmentId: Record<string, PdfCompressionResult>;
  error?: string;
}

interface StagedEmailFile {
  id: string;
  name: string;
  displayPath: string;
  savedDir: string | null;
  sizeBytes: number;
  actualPath: string | null;
  isPdf: boolean;
  isLossyCompressed: boolean;
  bytes?: Uint8Array | null;
  browserFile?: File;
}

interface FolderCrumb {
  label: string;
  fullPath: string;
}

interface AggregatedSpecs {
  maxInputPpi: number;
  targetPpi: number | null;
  jpegQuality: number | null;
  grayscaleApplied: boolean;
  imagesEvaluated: number;
  imagesCompressed: number;
  hezProjectBytesRemoved: number;
  metadataRemoved: string[];
  attachmentsCountBefore: number;
  attachmentsBytesBefore: number;
  attachmentsRemovedCount: number;
  attachmentsRemovedBytes: number;
}

// =========================================================================
// FORMATTING & PATH HELPERS (MB EXCLUSIVELY — NEVER KB OR B)
// =========================================================================

function formatMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.00 MB';
  if (bytes < TINY_FILE_THRESHOLD_BYTES) return '<0.01 MB';
  return `${(bytes / MB).toFixed(2)} MB`;
}

function ensurePdfExt(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'Document.pdf';
  return /\.pdf$/i.test(trimmed) ? trimmed : `${trimmed}.pdf`;
}

function normalizePathForCompare(p?: string | null): string {
  if (!p) return '';
  return p.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

function joinFolderAndFile(folder: string, fileName: string): string {
  const cleanFolder = folder.trim();
  if (!cleanFolder) return fileName;
  const usesBackslash = cleanFolder.includes('\\') || /^[a-zA-Z]:/.test(cleanFolder);
  const sep = usesBackslash ? '\\' : '/';
  const trimmed = cleanFolder.replace(/[\\/]+$/, '');
  if (/^[a-zA-Z]:$/.test(trimmed)) {
    return `${trimmed}\\${fileName}`;
  }
  return `${trimmed}${sep}${fileName}`;
}

/**
 * Parses a directory path into clickable folder crumbs.
 * - If under `Users\<username>\` (case-insensitive), strips everything through `<username>\`
 *   so users see e.g. `Downloads` › `Invoices`.
 * - Otherwise (power-user drive/network paths), shows full path from drive/network root up.
 */
function buildFolderCrumbs(dirPath?: string | null): FolderCrumb[] {
  if (!dirPath || !dirPath.trim()) return [];
  const raw = dirPath.trim();
  const usesBackslash = raw.includes('\\') || /^[a-zA-Z]:/.test(raw);
  const sep = usesBackslash ? '\\' : '/';

  // Check Users\<username>\ (case-insensitive)
  const usersMatch = raw.match(/^((?:[a-zA-Z]:)?[\\/]*users[\\/]+[^\\/]+)(?:[\\/]+(.*))?$/i);
  if (usersMatch) {
    const userRoot = usersMatch[1].replace(/[\\/]+$/, '');
    const rest = (usersMatch[2] || '').replace(/^[\\/]+|[\\/]+$/g, '');
    if (!rest) {
      const parts = userRoot.split(/[\\/]+/).filter(Boolean);
      const userName = parts[parts.length - 1] || userRoot;
      return [{ label: userName, fullPath: userRoot }];
    }
    const segments = rest.split(/[\\/]+/).filter(Boolean);
    const crumbs: FolderCrumb[] = [];
    let acc = userRoot;
    for (const seg of segments) {
      acc = `${acc}${sep}${seg}`;
      crumbs.push({ label: seg, fullPath: acc });
    }
    return crumbs;
  }

  // UNC network path: \\Server\Share\Folder
  if (raw.startsWith('\\\\')) {
    const segments = raw.slice(2).split(/\\+/).filter(Boolean);
    if (segments.length === 0) return [];
    const crumbs: FolderCrumb[] = [];
    let acc = `\\\\${segments[0]}`;
    crumbs.push({ label: `\\\\${segments[0]}`, fullPath: acc });
    for (let i = 1; i < segments.length; i++) {
      acc = `${acc}\\${segments[i]}`;
      crumbs.push({ label: segments[i], fullPath: acc });
    }
    return crumbs;
  }

  // Windows drive path: D:\Projects\2026
  const driveMatch = raw.match(/^([a-zA-Z]:)(?:[\\/]+(.*))?$/);
  if (driveMatch) {
    const drive = driveMatch[1];
    const rest = (driveMatch[2] || '').replace(/^[\\/]+|[\\/]+$/g, '');
    const crumbs: FolderCrumb[] = [{ label: drive, fullPath: `${drive}\\` }];
    if (!rest) return crumbs;
    const segments = rest.split(/[\\/]+/).filter(Boolean);
    let acc = drive;
    for (const seg of segments) {
      acc = `${acc}\\${seg}`;
      crumbs.push({ label: seg, fullPath: acc });
    }
    return crumbs;
  }

  // POSIX path: /Users/... or /mnt/data/...
  const isAbsPosix = raw.startsWith('/');
  const segments = raw.split('/').filter(Boolean);
  if (segments.length === 0) {
    return isAbsPosix ? [{ label: '/', fullPath: '/' }] : [];
  }
  const crumbs: FolderCrumb[] = [];
  let acc = isAbsPosix ? '' : '';
  for (let i = 0; i < segments.length; i++) {
    acc = isAbsPosix ? `${acc}/${segments[i]}` : i === 0 ? segments[i] : `${acc}/${segments[i]}`;
    crumbs.push({ label: segments[i], fullPath: acc });
  }
  return crumbs;
}

/**
 * Formats the user-facing saved folder + filename for Final Step.
 * Never exposes temp directory paths (`%TEMP%\HezPDF-Email\`).
 * Example: `C:\Users\Alex\Downloads\Invoice.pdf` -> `\Downloads\Invoice.pdf`
 */
function formatTrimmedDisplayFilePath(savedPath: string | null, savedDir: string | null, fileName: string): string {
  const dir = savedDir || dirnameFromPath(savedPath);
  if (!dir) return fileName;

  const trimmedDir = dir.trim();
  if (/hezpdf[-_]email/i.test(trimmedDir) || /\\temp\\/i.test(trimmedDir) || /\/tmp\//i.test(trimmedDir)) {
    return fileName;
  }

  const usersMatch = trimmedDir.match(/^(?:[a-zA-Z]:)?[\\/]*users[\\/]+[^\\/]+(?:[\\/]+(.*))?$/i);
  if (usersMatch) {
    const rest = (usersMatch[1] || '').replace(/^[\\/]+|[\\/]+$/g, '');
    if (!rest) return `\\${fileName}`;
    const normalizedRest = rest.replace(/\//g, '\\');
    return `\\${normalizedRest}\\${fileName}`;
  }

  return joinFolderAndFile(trimmedDir, fileName);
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

function getEmailFitBadge(totalBytes: number): {
  label: 'Will attach' | 'Probably will attach' | 'Will not attach';
  className: string;
} {
  if (totalBytes < OVER_LIMIT_BYTES) {
    return {
      label: 'Will attach',
      className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    };
  }
  if (totalBytes <= PROBABLE_LIMIT_BYTES) {
    return {
      label: 'Probably will attach',
      className: 'bg-amber-50 text-amber-800 border-amber-200',
    };
  }
  return {
    label: 'Will not attach',
    className: 'bg-red-50 text-red-700 border-red-200',
  };
}

function aggregateSpecs(
  resultsByAttachmentId: Record<string, PdfCompressionResult>,
  fallbackLevel: 'basic' | 'strong',
  fallbackGrayscale: boolean
): AggregatedSpecs {
  const list = Object.values(resultsByAttachmentId);
  if (list.length === 0) {
    return {
      maxInputPpi: 0,
      targetPpi: fallbackLevel === 'basic' ? 175 : 125,
      jpegQuality: fallbackLevel === 'basic' ? 0.82 : 0.7,
      grayscaleApplied: fallbackLevel === 'strong' && fallbackGrayscale,
      imagesEvaluated: 0,
      imagesCompressed: 0,
      hezProjectBytesRemoved: 0,
      metadataRemoved: [],
      attachmentsCountBefore: 0,
      attachmentsBytesBefore: 0,
      attachmentsRemovedCount: 0,
      attachmentsRemovedBytes: 0,
    };
  }

  let maxInputPpi = 0;
  let targetPpi: number | null = fallbackLevel === 'basic' ? 175 : 125;
  let jpegQuality: number | null = fallbackLevel === 'basic' ? 0.82 : 0.7;
  let grayscaleApplied = false;
  let imagesEvaluated = 0;
  let imagesCompressed = 0;
  let hezProjectBytesRemoved = 0;
  const metaSet = new Set<string>();
  let attachmentsCountBefore = 0;
  let attachmentsBytesBefore = 0;
  let attachmentsRemovedCount = 0;
  let attachmentsRemovedBytes = 0;

  for (const r of list) {
    if (r.maxInputPpi > maxInputPpi) maxInputPpi = r.maxInputPpi;
    if (r.targetPpi !== null) targetPpi = r.targetPpi;
    if (r.jpegQuality !== null) jpegQuality = r.jpegQuality;
    if (r.grayscaleApplied) grayscaleApplied = true;
    imagesEvaluated += r.imagesEvaluated;
    imagesCompressed += r.imagesCompressed;
    hezProjectBytesRemoved += r.hezProjectBytesRemoved;
    for (const m of r.metadataRemoved) metaSet.add(m);
    attachmentsCountBefore += r.attachmentsCountBefore;
    attachmentsBytesBefore += r.attachmentsBytesBefore;
    attachmentsRemovedCount += r.attachmentsRemovedCount;
    attachmentsRemovedBytes += r.attachmentsRemovedBytes;
  }

  return {
    maxInputPpi,
    targetPpi,
    jpegQuality,
    grayscaleApplied,
    imagesEvaluated,
    imagesCompressed,
    hezProjectBytesRemoved,
    metadataRemoved: Array.from(metaSet),
    attachmentsCountBefore,
    attachmentsBytesBefore,
    attachmentsRemovedCount,
    attachmentsRemovedBytes,
  };
}

// =========================================================================
// INLINE SVG POPUP: DRAG FOLDER FROM WINDOWS EXPLORER ADDRESS BAR
// =========================================================================

const ExplorerDragHintDiagram: React.FC<{ onClose: () => void }> = ({ onClose }) => (
  <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-3 space-y-2 relative">
    <div className="flex items-center justify-between gap-2">
      <span className="text-[11px] font-semibold text-blue-950">
        How to drag a folder from Windows Explorer
      </span>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close Explorer drag help"
        className="p-0.5 text-blue-700 hover:text-blue-950 rounded hover:bg-blue-100 cursor-pointer"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
    <svg
      viewBox="0 0 420 156"
      className="w-full h-auto rounded border border-slate-200 bg-white"
      role="img"
      aria-label="Diagram showing dragging the folder icon from the Windows Explorer address bar onto the HezPDF window"
    >
      {/* Explorer Window Frame */}
      <rect x="14" y="10" width="392" height="58" rx="6" fill="#F8FAFC" stroke="#CBD5E1" strokeWidth="1.2" />
      <rect x="14" y="10" width="392" height="18" rx="6" fill="#E2E8F0" />
      <text x="24" y="22" fontSize="9" fontWeight="600" fill="#475569" fontFamily="system-ui, sans-serif">
        File Explorer
      </text>
      {/* Address Bar */}
      <rect x="24" y="34" width="372" height="24" rx="4" fill="#FFFFFF" stroke="#94A3B8" strokeWidth="1" />
      {/* Folder icon in address bar (highlighted as drag handle) */}
      <rect x="29" y="37" width="22" height="18" rx="3" fill="#DBEAFE" stroke="#2563EB" strokeWidth="1.2" />
      <path d="M33 42 h5 l1.5 1.8 h6.5 v7.2 h-13 z" fill="#F59E0B" stroke="#B45309" strokeWidth="0.7" />
      {/* Address crumbs */}
      <text x="58" y="49" fontSize="9.5" fill="#64748B" fontFamily="system-ui, sans-serif">
        This PC  ›  Downloads  ›
      </text>
      <rect x="172" y="38" width="58" height="16" rx="3" fill="#EFF6FF" stroke="#93C5FD" strokeWidth="0.8" />
      <text x="180" y="49" fontSize="9.5" fontWeight="700" fill="#1D4ED8" fontFamily="system-ui, sans-serif">
        Invoices
      </text>

      {/* Drag Cursor on Folder Icon */}
      <g transform="translate(42, 49)">
        <path
          d="M0 0 L0 13 L3.5 10 L6.5 15 L8.5 14 L5.5 9 L10 9 Z"
          fill="#0F172A"
          stroke="#FFFFFF"
          strokeWidth="1"
        />
      </g>

      {/* Curved dashed drag arrow */}
      <path
        d="M 48 64 C 52 94, 118 96, 165 110"
        fill="none"
        stroke="#2563EB"
        strokeWidth="2"
        strokeDasharray="4 3"
      />
      <polygon points="163,105 173,112 161,114" fill="#2563EB" />
      <text x="68" y="88" fontSize="9" fontWeight="600" fill="#1D4ED8" fontFamily="system-ui, sans-serif">
        Drag folder icon or any folder
      </text>

      {/* HezPDF Target Window */}
      <rect
        x="176"
        y="96"
        width="230"
        height="48"
        rx="6"
        fill="#EFF6FF"
        stroke="#3B82F6"
        strokeWidth="1.4"
        strokeDasharray="5 3"
      />
      <text x="291" y="116" textAnchor="middle" fontSize="10" fontWeight="700" fill="#1E3A8A" fontFamily="system-ui, sans-serif">
        Drop anywhere on this HezPDF window
      </text>
      <text x="291" y="131" textAnchor="middle" fontSize="8.8" fill="#475569" fontFamily="system-ui, sans-serif">
        Destination folder updates automatically
      </text>
    </svg>
    <p className="text-[11px] text-blue-900/90 leading-snug">
      Grab the small folder icon at the left edge of the Windows Explorer address bar (or any folder
      in Explorer) and drop it directly onto this window.
    </p>
  </div>
);

// =========================================================================
// MAIN COMPONENT
// =========================================================================

export const EmailCompressModal: React.FC<EmailCompressModalProps> = ({
  isVisible = true,
  activeTabId,
  fileName,
  filePath,
  sourcePdfBytes,
  annotations,
  defaultMeasureSettings,
  currentPage,
  numPages,
  pageQueues,
  activePageQueueId,
  isDirty,
  isUntitled,
  hasIngestedAnnotations,
  openTabs,
  isBlueprintMode,
  sheetMetaByPage,
  pdfDocRevision,
  ocrBlocks,
  onBuildScopeBytes,
  onSaveAllPages,
  onSaveExtractedPages,
  onSaveCompressedCopy,
  onClose,
  onToast,
}) => {
  const desktop = useMemo(() => getDesktopBridge(), []);
  const primaryEntryStep: WizardStep = numPages <= 1 ? 2 : 1;

  // Primary doc live mirror (stays updated if renamed / saved in Step 2)
  const [primaryDocName, setPrimaryDocName] = useState<string>(fileName || 'Document.pdf');
  const [primaryDocPath, setPrimaryDocPath] = useState<string | null>(filePath ?? null);
  const [primaryDocDirty, setPrimaryDocDirty] = useState<boolean>(isDirty);
  const [primaryDocUntitled, setPrimaryDocUntitled] = useState<boolean>(isUntitled);
  const [primaryDocHasIngested, setPrimaryDocHasIngested] = useState<boolean>(hasIngestedAnnotations);

  useEffect(() => {
    setPrimaryDocName(fileName || 'Document.pdf');
  }, [fileName]);
  useEffect(() => {
    setPrimaryDocPath(filePath ?? null);
  }, [filePath]);
  useEffect(() => {
    setPrimaryDocDirty(isDirty);
  }, [isDirty]);
  useEffect(() => {
    setPrimaryDocUntitled(isUntitled);
  }, [isUntitled]);
  useEffect(() => {
    setPrimaryDocHasIngested(hasIngestedAnnotations);
  }, [hasIngestedAnnotations]);

  const primaryTargetDescriptor = useMemo<TargetDocDescriptor>(
    () => ({
      tabId: activeTabId,
      isPrimary: true,
      originalFileName: primaryDocName,
      originalFilePath: primaryDocPath,
      pdfBytes: sourcePdfBytes,
      annotations,
      defaultMeasureSettings,
      currentPage,
      numPages: Math.max(1, numPages),
      pageQueues,
      activePageQueueId,
      isDirty: primaryDocDirty,
      hasIngestedAnnotations: primaryDocHasIngested,
      isBlueprintMode,
      sheetMetaByPage,
      pdfDocRevision,
      ocrBlocks,
    }),
    [
      activeTabId,
      primaryDocName,
      primaryDocPath,
      sourcePdfBytes,
      annotations,
      defaultMeasureSettings,
      currentPage,
      numPages,
      pageQueues,
      activePageQueueId,
      primaryDocDirty,
      primaryDocHasIngested,
      isBlueprintMode,
      sheetMetaByPage,
      pdfDocRevision,
      ocrBlocks,
    ]
  );

  const buildTabDescriptor = useCallback(
    (tab: EmailOpenTabOption): TargetDocDescriptor => ({
      tabId: tab.id,
      isPrimary: tab.id === activeTabId,
      originalFileName: tab.fileName || 'Document.pdf',
      originalFilePath: tab.filePath ?? null,
      pdfBytes: tab.pdfBytes,
      annotations: tab.annotations,
      defaultMeasureSettings: tab.defaultMeasureSettings ?? defaultMeasureSettings,
      currentPage: Math.max(1, tab.currentPage || 1),
      numPages: Math.max(1, tab.numPages || 1),
      pageQueues: tab.pageQueues || [],
      activePageQueueId: tab.activePageQueueId,
      isDirty: tab.isDirty,
      hasIngestedAnnotations: Boolean(tab.hasIngestedAnnotations),
      isBlueprintMode: Boolean(tab.isBlueprintMode),
      sheetMetaByPage: tab.sheetMetaByPage,
      pdfDocRevision: tab.pdfDocRevision ?? 0,
      ocrBlocks: tab.ocrBlocks || [],
    }),
    [activeTabId, defaultMeasureSettings]
  );

  // Wizard step + All Settings toggle
  const [step, setStep] = useState<WizardStep>(primaryEntryStep);
  const [showAllSettings, setShowAllSettings] = useState<boolean>(false);

  // Active target for Steps 1 & 2: either primary doc or an extra open tab being added from Step 3
  const [pendingTabQueue, setPendingTabQueue] = useState<TargetDocDescriptor[]>([]);
  const [configuringExtraTab, setConfiguringExtraTab] = useState<TargetDocDescriptor | null>(null);
  const [routedOpenTabNotice, setRoutedOpenTabNotice] = useState<string | null>(null);

  const activeTarget: TargetDocDescriptor = configuringExtraTab ?? primaryTargetDescriptor;

  // Step 1 state
  const [activeScope, setActiveScope] = useState<ScopeSelection>(() => ({
    kind: 'all',
    pages: 'all',
    label: `All pages (${Math.max(1, numPages)})`,
  }));
  const [customRangeInput, setCustomRangeInput] = useState<string>('');
  const [step1Error, setStep1Error] = useState<string | null>(null);

  // Step 2 state
  const [step2FileName, setStep2FileName] = useState<string>(fileName || 'Document.pdf');
  const [step2Folder, setStep2Folder] = useState<string | null>(() => dirnameFromPath(filePath) ?? null);
  const [step2EditMode, setStep2EditMode] = useState<'rename' | 'save-copy'>('rename');
  const [step2Busy, setStep2Busy] = useState<boolean>(false);
  const [step2Error, setStep2Error] = useState<string | null>(null);
  const [step2Notice, setStep2Notice] = useState<string | null>(null);
  const [step2MismatchWarning, setStep2MismatchWarning] = useState<string | null>(null);
  const [step2SavedReadyToContinue, setStep2SavedReadyToContinue] = useState<boolean>(false);
  const [step2SavedAttachmentDraft, setStep2SavedAttachmentDraft] = useState<ConfiguredAttachment | null>(
    null
  );
  const [showExplorerHelp, setShowExplorerHelp] = useState<boolean>(false);
  const [droppedFilePrompt, setDroppedFilePrompt] = useState<{
    filePath: string;
    fileName: string;
    parentDir: string;
  } | null>(null);
  const [overwriteTargetPath, setOverwriteTargetPath] = useState<string | null>(null);

  // Step 3 state (configured attachments list)
  const [attachments, setAttachments] = useState<ConfiguredAttachment[]>(() => [
    {
      id: 'primary',
      isPrimary: true,
      isPdf: true,
      kind: 'primary-pdf',
      tabId: activeTabId,
      name: fileName || 'Document.pdf',
      savedPath: filePath ?? null,
      savedDir: dirnameFromPath(filePath) ?? null,
      scope: { kind: 'all', pages: 'all', label: `All pages (${Math.max(1, numPages)})` },
      workingBytes: sourcePdfBytes,
      savedBytes: null,
      annotations,
      defaultMeasureSettings,
      originalSizeBytes: sourcePdfBytes.byteLength,
    },
  ]);
  const [showAddSourceChoices, setShowAddSourceChoices] = useState<boolean>(false);
  const [showOpenTabList, setShowOpenTabList] = useState<boolean>(false);
  const [step3Busy, setStep3Busy] = useState<boolean>(false);
  const [step3Error, setStep3Error] = useState<string | null>(null);
  const browserFileInputRef = useRef<HTMLInputElement | null>(null);

  // Step 4 compression state
  const [losslessState, setLosslessState] = useState<CompressionVariantRecord>({
    status: 'idle',
    resultsByAttachmentId: {},
  });
  const [basicState, setBasicState] = useState<CompressionVariantRecord>({
    status: 'idle',
    resultsByAttachmentId: {},
  });
  const [strongColorState, setStrongColorState] = useState<CompressionVariantRecord>({
    status: 'idle',
    resultsByAttachmentId: {},
  });
  const [strongGrayState, setStrongGrayState] = useState<CompressionVariantRecord>({
    status: 'idle',
    resultsByAttachmentId: {},
  });

  const [selectedCompression, setSelectedCompression] = useState<CompressionChoice>('basic');
  const [strongKeepColor, setStrongKeepColor] = useState<boolean | null>(null);
  const [openSpecsFor, setOpenSpecsFor] = useState<'basic' | 'strong' | null>(null);
  const [losslessSummaryBeforeBytes, setLosslessSummaryBeforeBytes] = useState<number>(0);
  const [losslessSummaryAfterBytes, setLosslessSummaryAfterBytes] = useState<number>(0);
  const [step4Busy, setStep4Busy] = useState<boolean>(false);
  const [step4Error, setStep4Error] = useState<string | null>(null);
  const [didEnterStep4, setDidEnterStep4] = useState<boolean>(false);

  // Final Step state
  const [finalStepEntrySource, setFinalStepEntrySource] = useState<FinalStepEntrySource>('normal');
  const [finalCompressionUsed, setFinalCompressionUsed] = useState<CompressionChoice>('lossless');
  const [stagedFiles, setStagedFiles] = useState<StagedEmailFile[]>([]);
  const [isFastTracking, setIsFastTracking] = useState<boolean>(false);
  const [copiedToClipboard, setCopiedToClipboard] = useState<boolean>(false);
  const [isDraggingOut, setIsDraggingOut] = useState<boolean>(false);
  const [isSavingCompressedCopy, setIsSavingCompressedCopy] = useState<boolean>(false);
  const [finalError, setFinalError] = useState<string | null>(null);

  const losslessAbortRef = useRef<AbortController | null>(null);
  const bgCompressionAbortRef = useRef<AbortController | null>(null);
  const strongGrayAbortRef = useRef<AbortController | null>(null);
  const dragGestureCleanupRef = useRef<(() => void) | null>(null);
  const step3AttachmentsRef = useRef<ConfiguredAttachment[]>(attachments);
  step3AttachmentsRef.current = attachments;

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      losslessAbortRef.current?.abort();
      bgCompressionAbortRef.current?.abort();
      strongGrayAbortRef.current?.abort();
      dragGestureCleanupRef.current?.();
      dragGestureCleanupRef.current = null;
    };
  }, []);

  const isAnyBlockingWork =
    step2Busy || step3Busy || step4Busy || isFastTracking || isSavingCompressedCopy;

  // Escape closes when visible & idle
  useEffect(() => {
    if (!isVisible) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (isAnyBlockingWork) return;
      if (showExplorerHelp) {
        setShowExplorerHelp(false);
        return;
      }
      if (showAllSettings) {
        setShowAllSettings(false);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isVisible, isAnyBlockingWork, showExplorerHelp, showAllSettings, onClose]);

  // Helper: initialize Step 2 fields for a chosen target & scope
  const prepareStep2ForTarget = useCallback(
    (target: TargetDocDescriptor, scope: ScopeSelection) => {
      let suggested = target.originalFileName || 'Document.pdf';
      if (scope.kind !== 'all' && Array.isArray(scope.pages) && scope.pages.length > 0) {
        suggested = buildSmartExtractFilename({
          pages: scope.pages,
          totalPages: Math.max(1, target.numPages),
          isBlueprintMode: target.isBlueprintMode,
          sourceFileName: target.originalFileName,
          sheetMetaByPage: target.sheetMetaByPage,
          tabId: target.tabId,
          revision: target.pdfDocRevision,
          ocrBlocks: target.ocrBlocks,
        });
      }
      setActiveScope(scope);
      setStep2FileName(suggested);
      setStep2Folder(dirnameFromPath(target.originalFilePath) ?? null);
      setStep2EditMode('rename');
      setStep2Error(null);
      setStep2Notice(null);
      setStep2MismatchWarning(null);
      setStep2SavedReadyToContinue(false);
      setStep2SavedAttachmentDraft(null);
      setDroppedFilePrompt(null);
      setOverwriteTargetPath(null);
      setShowExplorerHelp(false);
      setStep(2);
    },
    []
  );

  // Start configuring an extra open tab (Step 1 -> Step 2 mini-pipeline; auto-skip Step 1 if 1 page)
  const beginExtraTabPipeline = useCallback(
    (target: TargetDocDescriptor, notice?: string | null) => {
      setConfiguringExtraTab(target);
      setRoutedOpenTabNotice(notice ?? null);
      setCustomRangeInput('');
      setStep1Error(null);
      setShowAddSourceChoices(false);
      setShowOpenTabList(false);
      if (target.numPages <= 1) {
        prepareStep2ForTarget(target, {
          kind: 'all',
          pages: 'all',
          label: 'All pages (1)',
        });
      } else {
        setStep(1);
      }
    },
    [prepareStep2ForTarget]
  );

  // Reset compression cache whenever attachments list changes
  const invalidateCompressionRuns = useCallback(() => {
    losslessAbortRef.current?.abort();
    bgCompressionAbortRef.current?.abort();
    strongGrayAbortRef.current?.abort();
    setLosslessState({ status: 'idle', resultsByAttachmentId: {} });
    setBasicState({ status: 'idle', resultsByAttachmentId: {} });
    setStrongColorState({ status: 'idle', resultsByAttachmentId: {} });
    setStrongGrayState({ status: 'idle', resultsByAttachmentId: {} });
    setStrongKeepColor(null);
    setOpenSpecsFor(null);
    setStep4Error(null);
  }, []);

  // =========================================================================
  // STEP 1: WHAT ARE YOU SENDING?
  // =========================================================================

  const nonEmptyQueues = useMemo(() => {
    const queues = (activeTarget.pageQueues || []).filter((q) => q.pages.length > 0);
    if (!activeTarget.activePageQueueId) return queues;
    return [...queues].sort((a, b) => {
      if (a.id === activeTarget.activePageQueueId) return -1;
      if (b.id === activeTarget.activePageQueueId) return 1;
      return 0;
    });
  }, [activeTarget.pageQueues, activeTarget.activePageQueueId]);

  const handleSelectScopeAll = () => {
    setStep1Error(null);
    prepareStep2ForTarget(activeTarget, {
      kind: 'all',
      pages: 'all',
      label: `All pages (${activeTarget.numPages})`,
    });
  };

  const handleSelectScopeCurrent = () => {
    setStep1Error(null);
    const pg = Math.max(1, Math.min(activeTarget.numPages, activeTarget.currentPage));
    prepareStep2ForTarget(activeTarget, {
      kind: 'current',
      pages: [pg],
      label: `Current page (Page ${pg})`,
    });
  };

  const handleSelectScopeQueue = (queue: PageQueue) => {
    setStep1Error(null);
    const validPages = Array.from(
      new Set(queue.pages.filter((p) => p >= 1 && p <= activeTarget.numPages))
    ).sort((a, b) => a - b);
    if (validPages.length === 0) {
      setStep1Error(`Queue "${queue.name}" has no valid pages.`);
      return;
    }
    prepareStep2ForTarget(activeTarget, {
      kind: 'queue',
      pages: validPages,
      label: `${queue.name} (${validPages.length} ${validPages.length === 1 ? 'page' : 'pages'})`,
      queueName: queue.name,
    });
  };

  const handleSelectScopeCustom = () => {
    const trimmed = customRangeInput.trim();
    if (!trimmed) {
      setStep1Error('Enter page numbers or ranges, e.g. 1-3, 5.');
      return;
    }
    const parsed = Array.from(new Set(parsePageRange(trimmed, activeTarget.numPages))).sort(
      (a, b) => a - b
    );
    if (parsed.length === 0) {
      setStep1Error(`No valid pages found in "${trimmed}" (1–${activeTarget.numPages}).`);
      return;
    }
    setStep1Error(null);
    prepareStep2ForTarget(activeTarget, {
      kind: 'custom',
      pages: parsed,
      label: `Pages ${trimmed} (${parsed.length} ${parsed.length === 1 ? 'page' : 'pages'})`,
    });
  };

  // =========================================================================
  // STEP 2: NAME, LOCATION & SAVE (WITH CRUMBS, DROP ZONE, RENAME VS COPY)
  // =========================================================================

  const folderCrumbs = useMemo(() => buildFolderCrumbs(step2Folder), [step2Folder]);
  const isAllPagesScope = activeScope.kind === 'all';
  const hasExistingFileOnDisk = Boolean(activeTarget.originalFilePath);
  const normalizedEditedName = ensurePdfExt(step2FileName);
  const normalizedOrigName = ensurePdfExt(activeTarget.originalFileName);
  const isFilenameEdited =
    normalizedEditedName.toLowerCase() !== normalizedOrigName.toLowerCase();
  const origFolder = dirnameFromPath(activeTarget.originalFilePath) ?? null;
  const isFolderChanged =
    normalizePathForCompare(step2Folder) !== normalizePathForCompare(origFolder);

  // Branch Rule: All pages + existing file + user edited filename -> show Rename vs Save a Copy
  const showRenameVsCopyChoice = isAllPagesScope && hasExistingFileOnDisk && isFilenameEdited;

  const isCleanSavedAllPages =
    isAllPagesScope &&
    hasExistingFileOnDisk &&
    !activeTarget.isDirty &&
    !activeTarget.hasIngestedAnnotations &&
    !isFilenameEdited &&
    !isFolderChanged &&
    !overwriteTargetPath;

  // Subscribe to desktop.onDesktopRawDrop while Step 2 is active and modal is visible
  useEffect(() => {
    if (!isVisible || step !== 2 || showAllSettings || !desktop?.onDesktopRawDrop) return;
    const unsubscribe = desktop.onDesktopRawDrop((items) => {
      if (!items || items.length === 0) return;
      const first = items[0];
      if (!first || !first.path) return;

      setStep2Error(null);
      setStep2Notice(null);

      if (first.isDir) {
        setStep2Folder(first.path);
        setDroppedFilePrompt(null);
        setOverwriteTargetPath(null);
        setStep2SavedReadyToContinue(false);
        return;
      }

      // Dropped a file, not a folder
      const droppedNorm = normalizePathForCompare(first.path);
      const currentNorm = normalizePathForCompare(activeTarget.originalFilePath);
      if (currentNorm && droppedNorm === currentNorm) {
        setDroppedFilePrompt(null);
        setStep2Notice(`"${first.name}" is already the current file.`);
        return;
      }

      const parentDir = dirnameFromPath(first.path) || '';
      setDroppedFilePrompt({
        filePath: first.path,
        fileName: first.name,
        parentDir,
      });
    });

    return () => {
      unsubscribe?.();
    };
  }, [isVisible, step, showAllSettings, desktop, activeTarget.originalFilePath]);

  // Finalize Step 2 attachment and move to Step 3 (or next queued open tab)
  const commitConfiguredAttachmentAndAdvance = useCallback(
    (configured: ConfiguredAttachment) => {
      invalidateCompressionRuns();
      if (configuringExtraTab) {
        setAttachments((prev) => [...prev, configured]);
        setConfiguringExtraTab(null);
        setRoutedOpenTabNotice(null);

        if (pendingTabQueue.length > 0) {
          const [nextTab, ...rest] = pendingTabQueue;
          setPendingTabQueue(rest);
          beginExtraTabPipeline(
            nextTab,
            `"${nextTab.originalFileName}" is already open in HezPDF — choose pages & save options below.`
          );
          return;
        }
        setStep(3);
      } else {
        setAttachments((prev) => {
          const others = prev.filter((a) => !a.isPrimary);
          return [{ ...configured, id: 'primary', isPrimary: true }, ...others];
        });
        setStep(3);
      }
    },
    [configuringExtraTab, pendingTabQueue, beginExtraTabPipeline, invalidateCompressionRuns]
  );

  // Save As (triggered by clicking any folder crumb or Pick Folder)
  const handleStep2SaveAsInDir = async (targetDir?: string) => {
    if (step2Busy) return;
    setStep2Busy(true);
    setStep2Error(null);
    setStep2Notice(null);
    setStep2MismatchWarning(null);
    setDroppedFilePrompt(null);

    const requestedName = ensurePdfExt(step2FileName);
    const effectiveDir = targetDir || step2Folder || undefined;

    try {
      if (isAllPagesScope) {
        const res = await onSaveAllPages({
          tabId: activeTarget.tabId,
          mode: 'save-as',
          targetName: requestedName,
          targetDir: effectiveDir,
        });
        if (!res.saved) return;

        const savedName = res.fileName || requestedName;
        const savedPath = res.filePath ?? null;
        const savedDir = dirnameFromPath(savedPath) ?? effectiveDir ?? null;

        if (activeTarget.isPrimary) {
          setPrimaryDocName(savedName);
          if (savedPath) setPrimaryDocPath(savedPath);
          setPrimaryDocDirty(false);
          setPrimaryDocUntitled(false);
          setPrimaryDocHasIngested(false);
        }

        const builtAttachment: ConfiguredAttachment = {
          id: activeTarget.isPrimary ? 'primary' : `tab-${activeTarget.tabId}-${Date.now()}`,
          isPrimary: activeTarget.isPrimary,
          isPdf: true,
          kind: activeTarget.isPrimary ? 'primary-pdf' : 'tab-pdf',
          tabId: activeTarget.tabId,
          name: savedName,
          savedPath,
          savedDir,
          scope: activeScope,
          workingBytes: activeTarget.pdfBytes,
          savedBytes: res.savedBytes ?? null,
          annotations: activeTarget.annotations,
          defaultMeasureSettings: activeTarget.defaultMeasureSettings,
          originalSizeBytes: res.savedBytes
            ? res.savedBytes.byteLength
            : activeTarget.pdfBytes.byteLength,
        };

        if (savedDir) setStep2Folder(savedDir);

        // Check mismatched filename
        if (savedName.trim().toLowerCase() !== requestedName.trim().toLowerCase()) {
          setStep2FileName(savedName);
          setStep2MismatchWarning(
            'You saved it with a different filename than you are going to attach it — mismatched file names can get confusing so we corrected the attachment name to match. You can change it back.'
          );
          setStep2SavedAttachmentDraft(builtAttachment);
          setStep2SavedReadyToContinue(true);
          return;
        }

        setStep2FileName(savedName);
        commitConfiguredAttachmentAndAdvance(builtAttachment);
      } else {
        // Extracted pages: always save a new copy, never touch the open tab
        const pages = Array.isArray(activeScope.pages) ? activeScope.pages : [activeTarget.currentPage];
        const res = await onSaveExtractedPages({
          tabId: activeTarget.tabId,
          pages,
          mode: 'save-as',
          targetName: requestedName,
          targetDir: effectiveDir,
        });
        if (!res || !res.saved) return;

        const savedName = res.fileName || requestedName;
        const savedPath = res.filePath ?? null;
        const savedDir = dirnameFromPath(savedPath) ?? effectiveDir ?? null;

        const builtAttachment: ConfiguredAttachment = {
          id: activeTarget.isPrimary ? 'primary' : `tab-${activeTarget.tabId}-${Date.now()}`,
          isPrimary: activeTarget.isPrimary,
          isPdf: true,
          kind: activeTarget.isPrimary ? 'primary-pdf' : 'tab-pdf',
          tabId: activeTarget.tabId,
          name: savedName,
          savedPath,
          savedDir,
          scope: activeScope,
          workingBytes: res.extractedWorkingBytes,
          savedBytes: res.savedPdfBytes,
          annotations: res.remappedAnnotations,
          defaultMeasureSettings: activeTarget.defaultMeasureSettings,
          originalSizeBytes: res.savedPdfBytes.byteLength,
        };

        if (savedDir) setStep2Folder(savedDir);

        if (savedName.trim().toLowerCase() !== requestedName.trim().toLowerCase()) {
          setStep2FileName(savedName);
          setStep2MismatchWarning(
            'You saved it with a different filename than you are going to attach it — mismatched file names can get confusing so we corrected the attachment name to match. You can change it back.'
          );
          setStep2SavedAttachmentDraft(builtAttachment);
          setStep2SavedReadyToContinue(true);
          return;
        }

        setStep2FileName(savedName);
        commitConfiguredAttachmentAndAdvance(builtAttachment);
      }
    } catch (err) {
      setStep2Error(err instanceof Error ? err.message : 'Could not save PDF.');
    } finally {
      setStep2Busy(false);
    }
  };

  // Primary Save button in Step 2
  const handleStep2Save = async () => {
    if (step2Busy) return;

    // If user already saved via Save As with a mismatched name and now clicks Continue/Save
    if (step2SavedReadyToContinue && step2SavedAttachmentDraft) {
      const finalAttachmentName = ensurePdfExt(step2FileName);
      commitConfiguredAttachmentAndAdvance({
        ...step2SavedAttachmentDraft,
        name: finalAttachmentName,
      });
      return;
    }

    setStep2Busy(true);
    setStep2Error(null);
    setStep2Notice(null);
    setStep2MismatchWarning(null);
    setDroppedFilePrompt(null);

    const requestedName = ensurePdfExt(step2FileName);
    const targetDir = step2Folder || dirnameFromPath(activeTarget.originalFilePath) || undefined;

    try {
      if (isAllPagesScope) {
        let mode: 'save-in-place' | 'save-as' | 'rename' | 'save-copy' | 'save-to-path' =
          'save-in-place';
        let targetPath: string | undefined;

        if (overwriteTargetPath) {
          mode = 'save-to-path';
          targetPath = overwriteTargetPath;
        } else if (showRenameVsCopyChoice) {
          mode = step2EditMode === 'rename' ? 'rename' : 'save-copy';
        } else if (isFolderChanged && targetDir && desktop?.saveFileInPlace) {
          mode = 'save-to-path';
          targetPath = joinFolderAndFile(targetDir, requestedName);
        } else if (!hasExistingFileOnDisk) {
          mode = targetDir && desktop?.saveFileInPlace ? 'save-to-path' : 'save-as';
          if (mode === 'save-to-path' && targetDir) {
            targetPath = joinFolderAndFile(targetDir, requestedName);
          }
        } else {
          mode = 'save-in-place';
        }

        const res = await onSaveAllPages({
          tabId: activeTarget.tabId,
          mode,
          targetName: requestedName,
          targetDir,
          targetPath,
        });
        if (!res.saved) {
          if (res.error) setStep2Error(res.error);
          return;
        }

        const savedName = res.fileName || requestedName;
        const savedPath = res.filePath ?? null;
        const savedDir = dirnameFromPath(savedPath) ?? targetDir ?? null;

        // Only update open primary tab metadata if NOT Save a Copy
        if (activeTarget.isPrimary && mode !== 'save-copy') {
          setPrimaryDocName(savedName);
          if (savedPath !== null) setPrimaryDocPath(savedPath);
          setPrimaryDocDirty(false);
          setPrimaryDocUntitled(false);
          setPrimaryDocHasIngested(false);
        }

        const builtAttachment: ConfiguredAttachment = {
          id: activeTarget.isPrimary ? 'primary' : `tab-${activeTarget.tabId}-${Date.now()}`,
          isPrimary: activeTarget.isPrimary,
          isPdf: true,
          kind: activeTarget.isPrimary ? 'primary-pdf' : 'tab-pdf',
          tabId: activeTarget.tabId,
          name: savedName,
          savedPath,
          savedDir,
          scope: activeScope,
          workingBytes: activeTarget.pdfBytes,
          savedBytes: res.savedBytes ?? null,
          annotations: activeTarget.annotations,
          defaultMeasureSettings: activeTarget.defaultMeasureSettings,
          originalSizeBytes: res.savedBytes
            ? res.savedBytes.byteLength
            : activeTarget.pdfBytes.byteLength,
        };

        if (
          mode === 'save-as' &&
          savedName.trim().toLowerCase() !== requestedName.trim().toLowerCase()
        ) {
          if (savedDir) setStep2Folder(savedDir);
          setStep2FileName(savedName);
          setStep2MismatchWarning(
            'You saved it with a different filename than you are going to attach it — mismatched file names can get confusing so we corrected the attachment name to match. You can change it back.'
          );
          setStep2SavedAttachmentDraft(builtAttachment);
          setStep2SavedReadyToContinue(true);
          return;
        }

        commitConfiguredAttachmentAndAdvance(builtAttachment);
      } else {
        // Extracted pages: always save a new copy without modifying open tab
        const pages = Array.isArray(activeScope.pages) ? activeScope.pages : [activeTarget.currentPage];
        const useDirectPath = Boolean(overwriteTargetPath);
        const useDirectDir = Boolean(!useDirectPath && targetDir && (desktop?.saveFileInPlace || desktop?.writeFilesToFolder));
        const mode: 'save-as' | 'save-to-dir' | 'save-to-path' = useDirectPath
          ? 'save-to-path'
          : useDirectDir
          ? 'save-to-dir'
          : 'save-as';

        const res = await onSaveExtractedPages({
          tabId: activeTarget.tabId,
          pages,
          mode,
          targetName: requestedName,
          targetDir,
          targetPath: overwriteTargetPath ?? undefined,
        });
        if (!res || !res.saved) return;

        const savedName = res.fileName || requestedName;
        const savedPath = res.filePath ?? null;
        const savedDir = dirnameFromPath(savedPath) ?? targetDir ?? null;

        const builtAttachment: ConfiguredAttachment = {
          id: activeTarget.isPrimary ? 'primary' : `tab-${activeTarget.tabId}-${Date.now()}`,
          isPrimary: activeTarget.isPrimary,
          isPdf: true,
          kind: activeTarget.isPrimary ? 'primary-pdf' : 'tab-pdf',
          tabId: activeTarget.tabId,
          name: savedName,
          savedPath,
          savedDir,
          scope: activeScope,
          workingBytes: res.extractedWorkingBytes,
          savedBytes: res.savedPdfBytes,
          annotations: res.remappedAnnotations,
          defaultMeasureSettings: activeTarget.defaultMeasureSettings,
          originalSizeBytes: res.savedPdfBytes.byteLength,
        };

        if (
          mode === 'save-as' &&
          savedName.trim().toLowerCase() !== requestedName.trim().toLowerCase()
        ) {
          if (savedDir) setStep2Folder(savedDir);
          setStep2FileName(savedName);
          setStep2MismatchWarning(
            'You saved it with a different filename than you are going to attach it — mismatched file names can get confusing so we corrected the attachment name to match. You can change it back.'
          );
          setStep2SavedAttachmentDraft(builtAttachment);
          setStep2SavedReadyToContinue(true);
          return;
        }

        commitConfiguredAttachmentAndAdvance(builtAttachment);
      }
    } catch (err) {
      setStep2Error(err instanceof Error ? err.message : 'Could not save PDF.');
    } finally {
      setStep2Busy(false);
    }
  };

  // Continue without saving (for clean files, or subtle skip link on extracted/dirty files)
  const handleStep2ContinueWithoutSaving = async () => {
    if (step2Busy) return;
    if (step2SavedReadyToContinue && step2SavedAttachmentDraft) {
      commitConfiguredAttachmentAndAdvance({
        ...step2SavedAttachmentDraft,
        name: ensurePdfExt(step2FileName),
      });
      return;
    }

    setStep2Busy(true);
    setStep2Error(null);
    const outName = ensurePdfExt(step2FileName);
    try {
      if (isAllPagesScope) {
        commitConfiguredAttachmentAndAdvance({
          id: activeTarget.isPrimary ? 'primary' : `tab-${activeTarget.tabId}-${Date.now()}`,
          isPrimary: activeTarget.isPrimary,
          isPdf: true,
          kind: activeTarget.isPrimary ? 'primary-pdf' : 'tab-pdf',
          tabId: activeTarget.tabId,
          name: outName,
          savedPath: activeTarget.originalFilePath,
          savedDir: step2Folder ?? dirnameFromPath(activeTarget.originalFilePath) ?? null,
          scope: activeScope,
          workingBytes: activeTarget.pdfBytes,
          savedBytes: null,
          annotations: activeTarget.annotations,
          defaultMeasureSettings: activeTarget.defaultMeasureSettings,
          originalSizeBytes: activeTarget.pdfBytes.byteLength,
        });
      } else {
        const pages = Array.isArray(activeScope.pages) ? activeScope.pages : [activeTarget.currentPage];
        const built = await onBuildScopeBytes({
          tabId: activeTarget.tabId,
          pages,
          outFileName: outName,
        });
        if (!built) {
          setStep2Error('Could not prepare extracted pages.');
          return;
        }
        commitConfiguredAttachmentAndAdvance({
          id: activeTarget.isPrimary ? 'primary' : `tab-${activeTarget.tabId}-${Date.now()}`,
          isPrimary: activeTarget.isPrimary,
          isPdf: true,
          kind: activeTarget.isPrimary ? 'primary-pdf' : 'tab-pdf',
          tabId: activeTarget.tabId,
          name: outName,
          savedPath: null,
          savedDir: step2Folder ?? null,
          scope: activeScope,
          workingBytes: built.workingBytes,
          savedBytes: built.exportBytes,
          annotations: built.remappedAnnotations,
          defaultMeasureSettings: built.defaultMeasureSettings ?? activeTarget.defaultMeasureSettings,
          originalSizeBytes: built.exportBytes.byteLength,
        });
      }
    } catch (err) {
      setStep2Error(err instanceof Error ? err.message : 'Could not prepare PDF.');
    } finally {
      setStep2Busy(false);
    }
  };

  // =========================================================================
  // STEP 3: ADD MORE ATTACHMENTS?
  // =========================================================================

  const extraAttachments = useMemo(
    () => attachments.filter((a) => !a.isPrimary),
    [attachments]
  );

  const attachedTabIds = useMemo(() => {
    const ids = new Set<string>();
    for (const a of attachments) {
      if (a.tabId) ids.add(a.tabId);
    }
    return ids;
  }, [attachments]);

  const availableOpenTabs = useMemo(
    () => openTabs.filter((t) => !attachedTabIds.has(t.id)),
    [openTabs, attachedTabIds]
  );

  const allOpenTabDescriptorsByPath = useMemo(() => {
    const map = new Map<string, TargetDocDescriptor>();
    if (primaryDocPath) {
      map.set(normalizePathForCompare(primaryDocPath), primaryTargetDescriptor);
    }
    for (const tab of openTabs) {
      if (tab.filePath) {
        map.set(normalizePathForCompare(tab.filePath), buildTabDescriptor(tab));
      }
    }
    return map;
  }, [primaryDocPath, primaryTargetDescriptor, openTabs, buildTabDescriptor]);

  const handleRemoveAttachment = (id: string) => {
    if (isAnyBlockingWork) return;
    invalidateCompressionRuns();
    setAttachments((prev) => prev.filter((a) => a.isPrimary || a.id !== id));
  };

  const handlePickFromOpenTab = (tab: EmailOpenTabOption) => {
    beginExtraTabPipeline(buildTabDescriptor(tab));
  };

  const handlePickFromPc = async () => {
    if (step3Busy) return;
    setStep3Error(null);
    setShowOpenTabList(false);

    if (desktop?.pickAnyFilesDialog) {
      try {
        const primary = attachments.find((a) => a.isPrimary);
        const picked = await desktop.pickAnyFilesDialog({
          defaultDir: primary?.savedDir || dirnameFromPath(primaryDocPath),
        });
        if (!picked || picked.length === 0) return;

        const matchedOpenTabs: TargetDocDescriptor[] = [];
        const directAdditions: ConfiguredAttachment[] = [];
        const existingPaths = new Set(
          attachments
            .map((a) => normalizePathForCompare(a.savedPath))
            .filter(Boolean)
        );

        for (const file of picked) {
          const norm = normalizePathForCompare(file.path);
          const isPdf = file.name.toLowerCase().endsWith('.pdf');
          const matchingTab = isPdf && norm ? allOpenTabDescriptorsByPath.get(norm) : undefined;

          if (matchingTab) {
            matchedOpenTabs.push(matchingTab);
            continue;
          }

          if (norm && existingPaths.has(norm)) continue;
          if (norm) existingPaths.add(norm);

          directAdditions.push({
            id: `ext-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            isPrimary: false,
            isPdf,
            kind: 'other-file',
            name: file.name,
            savedPath: file.path,
            savedDir: dirnameFromPath(file.path) ?? null,
            originalSizeBytes: Math.max(0, file.sizeBytes || 0),
          });
        }

        if (directAdditions.length > 0) {
          invalidateCompressionRuns();
          setAttachments((prev) => [...prev, ...directAdditions]);
        }

        if (matchedOpenTabs.length > 0) {
          const [firstTab, ...restTabs] = matchedOpenTabs;
          setPendingTabQueue(restTabs);
          beginExtraTabPipeline(
            firstTab,
            `"${firstTab.originalFileName}" is already open in HezPDF — routed through your open tab so unsaved edits and page selection aren't missed.`
          );
          return;
        }

        setShowAddSourceChoices(false);
      } catch (err) {
        console.error('pickAnyFilesDialog failed:', err);
        setStep3Error('Could not open file picker.');
      }
      return;
    }

    browserFileInputRef.current?.click();
  };

  const handleBrowserFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    e.target.value = '';

    const additions: ConfiguredAttachment[] = [];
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
        isPrimary: false,
        isPdf,
        kind: 'other-file',
        name: f.name,
        savedPath: null,
        savedDir: null,
        workingBytes: bytes,
        originalSizeBytes: f.size,
        browserFile: f,
      });
    }

    if (additions.length > 0) {
      invalidateCompressionRuns();
      setAttachments((prev) => [...prev, ...additions]);
      setShowAddSourceChoices(false);
    }
  };

  // =========================================================================
  // COMPRESSION ENGINE HELPERS (LOSSLESS, BASIC, STRONG, STRONG GRAYSCALE)
  // =========================================================================

  const runCompressionForAllPdfs = useCallback(
    async (
      items: ConfiguredAttachment[],
      level: PdfCompressionLevel,
      grayscale: boolean,
      signal: AbortSignal
    ): Promise<Record<string, PdfCompressionResult>> => {
      const results: Record<string, PdfCompressionResult> = {};
      const pdfItems = items.filter((a) => a.isPdf);

      for (const item of pdfItems) {
        if (signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        let srcBytes = item.workingBytes ?? item.savedBytes ?? null;
        if (!srcBytes && item.savedPath && desktop?.readFileFromPath) {
          const loaded = await desktop.readFileFromPath(item.savedPath);
          if (loaded?.bytes) {
            srcBytes = loaded.bytes;
          }
        }
        if (!srcBytes && item.browserFile) {
          srcBytes = new Uint8Array(await item.browserFile.arrayBuffer());
        }
        if (!srcBytes) continue;

        const res = await compressPdfDocument({
          pdfBytes: srcBytes,
          level,
          annotations: item.annotations ?? [],
          defaultMeasureSettings: item.defaultMeasureSettings ?? defaultMeasureSettings,
          grayscale: level === 'strong' ? grayscale : false,
          removeAttachments: true,
          signal,
        });
        results[item.id] = res;
      }

      return results;
    },
    [desktop, defaultMeasureSettings]
  );

  const computeTotalBytesWithResults = useCallback(
    (items: ConfiguredAttachment[], resultsById?: Record<string, PdfCompressionResult>): number => {
      return items.reduce((sum, item) => {
        if (item.isPdf && resultsById?.[item.id]) {
          return sum + resultsById[item.id].compressedSize;
        }
        return sum + item.originalSizeBytes;
      }, 0);
    },
    []
  );

  const computePdfOnlyBytesWithResults = useCallback(
    (items: ConfiguredAttachment[], resultsById?: Record<string, PdfCompressionResult>): number => {
      return items.reduce((sum, item) => {
        if (!item.isPdf) return sum;
        if (resultsById?.[item.id]) {
          return sum + resultsById[item.id].compressedSize;
        }
        return sum + item.originalSizeBytes;
      }, 0);
    },
    []
  );

  // Stage files into temp (never exposing temp path in UI) & navigate to Final Step
  const stageAndEnterFinalStep = useCallback(
    async (params: {
      items: ConfiguredAttachment[];
      choice: CompressionChoice;
      resultsById?: Record<string, PdfCompressionResult>;
      entrySource: FinalStepEntrySource;
      autoCopyToClipboard: boolean;
    }) => {
      const { items, choice, resultsById, entrySource, autoCopyToClipboard } = params;
      setFinalError(null);
      setCopiedToClipboard(false);

      const isLossy = choice === 'basic' || choice === 'strong';

      const needsTemp = items.some((item) => {
        if (item.isPdf && resultsById?.[item.id]) return true;
        if (!item.savedPath) return true;
        return false;
      });

      if (needsTemp && desktop?.clearTempEmailDir) {
        try {
          await desktop.clearTempEmailDir();
        } catch (err) {
          console.warn('clearTempEmailDir warning:', err);
        }
      }

      const usedNames = new Set<string>();
      const makeUniqueName = (baseName: string): string => {
        const lower = baseName.toLowerCase();
        if (!usedNames.has(lower)) {
          usedNames.add(lower);
          return baseName;
        }
        const dotIdx = baseName.lastIndexOf('.');
        const stem = dotIdx > 0 ? baseName.slice(0, dotIdx) : baseName;
        const ext = dotIdx > 0 ? baseName.slice(dotIdx) : '';
        let suffix = 2;
        while (usedNames.has(`${stem} (${suffix})${ext}`.toLowerCase())) {
          suffix++;
        }
        const candidate = `${stem} (${suffix})${ext}`;
        usedNames.add(candidate.toLowerCase());
        return candidate;
      };

      const staged: StagedEmailFile[] = [];

      for (const item of items) {
        const compRes = item.isPdf ? resultsById?.[item.id] : undefined;
        const outName = makeUniqueName(item.name);
        const displayPath = formatTrimmedDisplayFilePath(item.savedPath, item.savedDir, item.name);

        if (compRes) {
          let tempPath: string | null = null;
          if (desktop?.writeTempEmailFile) {
            tempPath = await desktop.writeTempEmailFile(outName, compRes.compressedBytes);
          }
          staged.push({
            id: item.id,
            name: item.name,
            displayPath,
            savedDir: item.savedDir || dirnameFromPath(item.savedPath) || null,
            sizeBytes: compRes.compressedSize,
            actualPath: tempPath || item.savedPath,
            isPdf: true,
            isLossyCompressed: isLossy,
            bytes: compRes.compressedBytes,
          });
        } else if (item.savedPath) {
          staged.push({
            id: item.id,
            name: item.name,
            displayPath,
            savedDir: item.savedDir || dirnameFromPath(item.savedPath) || null,
            sizeBytes: item.originalSizeBytes,
            actualPath: item.savedPath,
            isPdf: item.isPdf,
            isLossyCompressed: false,
            bytes: item.savedBytes ?? item.workingBytes ?? null,
            browserFile: item.browserFile,
          });
        } else {
          let rawBytes = item.savedBytes ?? item.workingBytes ?? null;
          if (!rawBytes && item.browserFile) {
            rawBytes = new Uint8Array(await item.browserFile.arrayBuffer());
          }
          let tempPath: string | null = null;
          if (rawBytes && desktop?.writeTempEmailFile) {
            tempPath = await desktop.writeTempEmailFile(outName, rawBytes);
          }
          staged.push({
            id: item.id,
            name: item.name,
            displayPath,
            savedDir: item.savedDir,
            sizeBytes: rawBytes ? rawBytes.byteLength : item.originalSizeBytes,
            actualPath: tempPath,
            isPdf: item.isPdf,
            isLossyCompressed: false,
            bytes: rawBytes,
            browserFile: item.browserFile,
          });
        }
      }

      setStagedFiles(staged);
      setFinalStepEntrySource(entrySource);
      setFinalCompressionUsed(choice);
      setShowAllSettings(false);
      setStep('final');

      if (autoCopyToClipboard && desktop?.copyFilesToClipboard) {
        const paths = staged.map((f) => f.actualPath).filter((p): p is string => Boolean(p));
        if (paths.length > 0) {
          try {
            await desktop.copyFilesToClipboard(paths);
            setCopiedToClipboard(true);
          } catch (err) {
            console.warn('Auto copyFilesToClipboard failed:', err);
          }
        }
      }
    },
    [desktop]
  );

  // Background runner for Basic + Strong when Step 4 is over 20 MB
  const startBackgroundBasicAndStrong = useCallback(
    (items: ConfiguredAttachment[]) => {
      bgCompressionAbortRef.current?.abort();
      const controller = new AbortController();
      bgCompressionAbortRef.current = controller;

      setBasicState({ status: 'running', resultsByAttachmentId: {} });
      setStrongColorState({ status: 'running', resultsByAttachmentId: {} });

      void (async () => {
        try {
          const basicResults = await runCompressionForAllPdfs(
            items,
            'basic',
            false,
            controller.signal
          );
          if (controller.signal.aborted) return;
          setBasicState({ status: 'done', resultsByAttachmentId: basicResults });

          const strongResults = await runCompressionForAllPdfs(
            items,
            'strong',
            false,
            controller.signal
          );
          if (controller.signal.aborted) return;
          setStrongColorState({ status: 'done', resultsByAttachmentId: strongResults });
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') return;
          const msg = err instanceof Error ? err.message : 'Compression failed.';
          setBasicState((prev) =>
            prev.status === 'running' ? { status: 'error', resultsByAttachmentId: {}, error: msg } : prev
          );
          setStrongColorState((prev) =>
            prev.status === 'running' ? { status: 'error', resultsByAttachmentId: {}, error: msg } : prev
          );
        }
      })();
    },
    [runCompressionForAllPdfs]
  );

  // Trigger Strong Grayscale when user selects Strong -> "No" (don't keep color)
  const triggerStrongGrayscale = useCallback(
    (items: ConfiguredAttachment[]) => {
      strongGrayAbortRef.current?.abort();
      const controller = new AbortController();
      strongGrayAbortRef.current = controller;
      setStrongGrayState({ status: 'running', resultsByAttachmentId: {} });

      void (async () => {
        try {
          const res = await runCompressionForAllPdfs(items, 'strong', true, controller.signal);
          if (controller.signal.aborted) return;
          setStrongGrayState({ status: 'done', resultsByAttachmentId: res });
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') return;
          setStrongGrayState({
            status: 'error',
            resultsByAttachmentId: {},
            error: err instanceof Error ? err.message : 'Grayscale compression failed.',
          });
        }
      })();
    },
    [runCompressionForAllPdfs]
  );

  // Finish Step 3 -> Lossless auto-run + progressive Step 4 / Final Step routing
  const handleFinishStep3 = async () => {
    if (step3Busy) return;
    setStep3Busy(true);
    setStep3Error(null);
    setStep4Error(null);

    const currentItems = step3AttachmentsRef.current;
    const beforeTotal = computeTotalBytesWithResults(currentItems);
    setLosslessSummaryBeforeBytes(beforeTotal);
    setLosslessState({ status: 'running', resultsByAttachmentId: {} });

    losslessAbortRef.current?.abort();
    const controller = new AbortController();
    losslessAbortRef.current = controller;

    let enteredStep4Progressively = false;
    const slowTimer = window.setTimeout(() => {
      if (!controller.signal.aborted) {
        enteredStep4Progressively = true;
        setDidEnterStep4(true);
        setStep(4);
      }
    }, FAST_LOSSLESS_THRESHOLD_MS);

    try {
      const losslessResults = await runCompressionForAllPdfs(
        currentItems,
        'lossless',
        false,
        controller.signal
      );
      window.clearTimeout(slowTimer);
      if (controller.signal.aborted) return;

      const afterTotal = computeTotalBytesWithResults(currentItems, losslessResults);
      setLosslessSummaryAfterBytes(afterTotal);
      setLosslessState({ status: 'done', resultsByAttachmentId: losslessResults });

      if (afterTotal < OVER_LIMIT_BYTES) {
        setDidEnterStep4(enteredStep4Progressively);
        await stageAndEnterFinalStep({
          items: currentItems,
          choice: 'lossless',
          resultsById: losslessResults,
          entrySource: 'normal',
          autoCopyToClipboard: false,
        });
        return;
      }

      // Over 20 MB -> stay in Step 4 and run Basic & Strong in the background
      setDidEnterStep4(true);
      setSelectedCompression('basic');
      setStrongKeepColor(null);
      setStep(4);
      startBackgroundBasicAndStrong(currentItems);
    } catch (err) {
      window.clearTimeout(slowTimer);
      if (err instanceof Error && err.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : 'Could not prepare PDF attachments.';
      setLosslessState({ status: 'error', resultsByAttachmentId: {}, error: msg });
      if (enteredStep4Progressively) {
        setStep4Error(msg);
      } else {
        setStep3Error(msg);
      }
    } finally {
      setStep3Busy(false);
    }
  };

  // Header "Final Step" fast-track button
  const handleFastTrackFinalStep = async () => {
    if (isAnyBlockingWork) return;
    setIsFastTracking(true);
    setStep3Error(null);
    setStep4Error(null);
    setFinalError(null);

    const controller = new AbortController();
    losslessAbortRef.current?.abort();
    losslessAbortRef.current = controller;

    try {
      // Make sure primary attachment reflects current Step 2 filename/scope if user hasn't committed yet
      let itemsToUse = step3AttachmentsRef.current;
      if (step === 1 || (step === 2 && !configuringExtraTab)) {
        const primaryScope = step === 1 ? { kind: 'all' as const, pages: 'all' as const, label: `All pages (${primaryTargetDescriptor.numPages})` } : activeScope;
        const primaryName = step === 1 ? primaryDocName : ensurePdfExt(step2FileName);
        if (primaryScope.kind === 'all') {
          itemsToUse = [
            {
              id: 'primary',
              isPrimary: true,
              isPdf: true,
              kind: 'primary-pdf',
              tabId: activeTabId,
              name: primaryName,
              savedPath: primaryDocPath,
              savedDir: (step === 2 ? step2Folder : dirnameFromPath(primaryDocPath)) ?? null,
              scope: primaryScope,
              workingBytes: sourcePdfBytes,
              savedBytes: null,
              annotations,
              defaultMeasureSettings,
              originalSizeBytes: sourcePdfBytes.byteLength,
            },
            ...itemsToUse.filter((a) => !a.isPrimary),
          ];
        } else if (Array.isArray(primaryScope.pages) && primaryScope.pages.length > 0) {
          const built = await onBuildScopeBytes({
            tabId: activeTabId,
            pages: primaryScope.pages,
            outFileName: primaryName,
          });
          if (built) {
            itemsToUse = [
              {
                id: 'primary',
                isPrimary: true,
                isPdf: true,
                kind: 'primary-pdf',
                tabId: activeTabId,
                name: primaryName,
                savedPath: null,
                savedDir: step2Folder ?? dirnameFromPath(primaryDocPath) ?? null,
                scope: primaryScope,
                workingBytes: built.workingBytes,
                savedBytes: built.exportBytes,
                annotations: built.remappedAnnotations,
                defaultMeasureSettings: built.defaultMeasureSettings ?? defaultMeasureSettings,
                originalSizeBytes: built.exportBytes.byteLength,
              },
              ...itemsToUse.filter((a) => !a.isPrimary),
            ];
          }
        }
        setAttachments(itemsToUse);
      }

      const losslessResults = await runCompressionForAllPdfs(
        itemsToUse,
        'lossless',
        false,
        controller.signal
      );
      if (controller.signal.aborted) return;

      setLosslessState({ status: 'done', resultsByAttachmentId: losslessResults });
      await stageAndEnterFinalStep({
        items: itemsToUse,
        choice: 'lossless',
        resultsById: losslessResults,
        entrySource: 'fast-track',
        autoCopyToClipboard: true,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : 'Could not fast-track to Final Step.';
      setFinalError(msg);
      onToast?.(msg);
    } finally {
      setIsFastTracking(false);
    }
  };

  // =========================================================================
  // STEP 4: SELECTION & PROCEED TO FINAL STEP
  // =========================================================================

  const activeStrongVariant =
    strongKeepColor === false ? strongGrayState : strongColorState;

  const activePreviewResults = useMemo<Record<string, PdfCompressionResult>>(() => {
    if (selectedCompression === 'basic' && basicState.status === 'done') {
      return basicState.resultsByAttachmentId;
    }
    if (selectedCompression === 'strong' && activeStrongVariant.status === 'done') {
      return activeStrongVariant.resultsByAttachmentId;
    }
    return losslessState.resultsByAttachmentId;
  }, [selectedCompression, basicState, activeStrongVariant, losslessState]);

  const sortedStep4Attachments = useMemo(() => {
    const nonPdfs = attachments.filter((a) => !a.isPdf);
    const pdfs = attachments.filter((a) => a.isPdf);
    return [...nonPdfs, ...pdfs];
  }, [attachments]);

  const losslessTotalBytes = useMemo(
    () => computeTotalBytesWithResults(attachments, losslessState.resultsByAttachmentId),
    [attachments, losslessState.resultsByAttachmentId, computeTotalBytesWithResults]
  );

  const losslessPdfOnlyBytes = useMemo(
    () => computePdfOnlyBytesWithResults(attachments, losslessState.resultsByAttachmentId),
    [attachments, losslessState.resultsByAttachmentId, computePdfOnlyBytesWithResults]
  );

  const nonPdfAttachments = useMemo(() => attachments.filter((a) => !a.isPdf), [attachments]);

  const showNonPdfDominanceWarning =
    losslessState.status === 'done' &&
    losslessTotalBytes >= OVER_LIMIT_BYTES &&
    losslessPdfOnlyBytes < NON_PDF_DOMINANT_PDF_CAP_BYTES &&
    nonPdfAttachments.length > 0;

  const basicTotalBytes = useMemo(
    () =>
      basicState.status === 'done'
        ? computeTotalBytesWithResults(attachments, basicState.resultsByAttachmentId)
        : null,
    [attachments, basicState, computeTotalBytesWithResults]
  );

  const strongTotalBytes = useMemo(
    () =>
      activeStrongVariant.status === 'done'
        ? computeTotalBytesWithResults(attachments, activeStrongVariant.resultsByAttachmentId)
        : null,
    [attachments, activeStrongVariant, computeTotalBytesWithResults]
  );

  const originalTotalBytes = useMemo(
    () => computeTotalBytesWithResults(attachments),
    [attachments, computeTotalBytesWithResults]
  );

  const basicSpecs = useMemo(
    () => aggregateSpecs(basicState.resultsByAttachmentId, 'basic', false),
    [basicState.resultsByAttachmentId]
  );

  const strongSpecs = useMemo(
    () =>
      aggregateSpecs(
        activeStrongVariant.resultsByAttachmentId,
        'strong',
        strongKeepColor === false
      ),
    [activeStrongVariant.resultsByAttachmentId, strongKeepColor]
  );

  const handleSelectStrongColorAnswer = (keepColor: boolean) => {
    setStrongKeepColor(keepColor);
    if (!keepColor) {
      if (strongGrayState.status === 'idle' || strongGrayState.status === 'error') {
        triggerStrongGrayscale(attachments);
      }
    }
  };

  const handleProceedFromStep4 = async (overrideChoice?: CompressionChoice) => {
    if (step4Busy) return;
    const choice = overrideChoice ?? selectedCompression;
    setStep4Busy(true);
    setStep4Error(null);

    try {
      let chosenResults = losslessState.resultsByAttachmentId;
      if (choice === 'basic') {
        if (basicState.status !== 'done') {
          const ctrl = new AbortController();
          chosenResults = await runCompressionForAllPdfs(attachments, 'basic', false, ctrl.signal);
          setBasicState({ status: 'done', resultsByAttachmentId: chosenResults });
        } else {
          chosenResults = basicState.resultsByAttachmentId;
        }
      } else if (choice === 'strong') {
        const useGray = strongKeepColor === false;
        const variant = useGray ? strongGrayState : strongColorState;
        if (variant.status !== 'done') {
          const ctrl = new AbortController();
          chosenResults = await runCompressionForAllPdfs(attachments, 'strong', useGray, ctrl.signal);
          if (useGray) {
            setStrongGrayState({ status: 'done', resultsByAttachmentId: chosenResults });
          } else {
            setStrongColorState({ status: 'done', resultsByAttachmentId: chosenResults });
          }
        } else {
          chosenResults = variant.resultsByAttachmentId;
        }
      } else {
        // 'cloud' or 'lossless' -> keep Lossless / original quality
        chosenResults = losslessState.resultsByAttachmentId;
      }

      await stageAndEnterFinalStep({
        items: attachments,
        choice,
        resultsById: chosenResults,
        entrySource: 'normal',
        autoCopyToClipboard: false,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setStep4Error(err instanceof Error ? err.message : 'Could not prepare compressed files.');
    } finally {
      setStep4Busy(false);
    }
  };

  // =========================================================================
  // FINAL STEP: COPY, DRAG, SAVE COMPRESSED COPY
  // =========================================================================

  const readyPaths = useMemo(
    () => stagedFiles.map((f) => f.actualPath).filter((p): p is string => Boolean(p)),
    [stagedFiles]
  );
  const canDesktopCopy = Boolean(desktop?.copyFilesToClipboard && readyPaths.length > 0);
  const canDesktopDrag = Boolean(desktop?.startFileDrag && readyPaths.length > 0);
  const stagedTotalBytes = useMemo(
    () => stagedFiles.reduce((sum, f) => sum + f.sizeBytes, 0),
    [stagedFiles]
  );

  const canUseWebShare = useMemo(() => {
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false;
    return typeof navigator.canShare === 'function';
  }, []);

  const handleCopyToClipboard = async () => {
    if (!desktop?.copyFilesToClipboard || readyPaths.length === 0) return;
    setFinalError(null);
    try {
      await desktop.copyFilesToClipboard(readyPaths);
      setCopiedToClipboard(true);
      onToast?.(
        `Copied ${readyPaths.length} ${readyPaths.length === 1 ? 'file' : 'files'} to clipboard — press Ctrl+V in your email.`
      );
    } catch (err) {
      console.error('copyFilesToClipboard failed:', err);
      setFinalError('Could not copy files to the OS clipboard.');
    }
  };

  const handleStartNativeDrag = async () => {
    if (!desktop?.startFileDrag || readyPaths.length === 0) return;
    setFinalError(null);
    setIsDraggingOut(true);
    try {
      await desktop.startFileDrag(readyPaths);
    } catch (err) {
      console.error('startFileDrag failed:', err);
      setFinalError('Could not start native file drag.');
    } finally {
      setIsDraggingOut(false);
    }
  };

  const handleDragBoxMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || isDraggingOut || !canDesktopDrag) return;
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
        void handleStartNativeDrag();
      }
    };

    const onMouseUp = () => {
      cleanup();
    };

    dragGestureCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const handleDownloadStaged = async () => {
    for (const f of stagedFiles) {
      if (f.bytes) {
        triggerFileDownload(
          f.bytes,
          f.name,
          f.isPdf ? 'application/pdf' : 'application/octet-stream'
        );
      } else if (f.browserFile) {
        const bytes = new Uint8Array(await f.browserFile.arrayBuffer());
        triggerFileDownload(bytes, f.name, f.browserFile.type || 'application/octet-stream');
      }
    }
    onToast?.(`Downloaded ${stagedFiles.length} ${stagedFiles.length === 1 ? 'file' : 'files'}.`);
  };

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
      if (navigator.canShare && !navigator.canShare({ files: shareFiles })) return;
      await navigator.share({
        title: stagedFiles[0]?.name || 'PDF Attachment',
        files: shareFiles,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
    }
  };

  const handleSaveCompressedCopyClick = async () => {
    if (isSavingCompressedCopy) return;
    const lossyFiles = stagedFiles.filter((f) => f.isPdf && f.isLossyCompressed && f.bytes);
    if (lossyFiles.length === 0) return;
    setIsSavingCompressedCopy(true);
    try {
      for (const f of lossyFiles) {
        if (!f.bytes) continue;
        await onSaveCompressedCopy(
          f.bytes,
          buildCompressedCopyFileName(f.name),
          f.savedDir ?? undefined
        );
      }
    } finally {
      setIsSavingCompressedCopy(false);
    }
  };

  const hasLossyCompressedOutput =
    (finalCompressionUsed === 'basic' || finalCompressionUsed === 'strong') &&
    stagedFiles.some((f) => f.isPdf && f.isLossyCompressed && Boolean(f.bytes));

  // =========================================================================
  // BACK BUTTON LOGIC (EVERY STEP PAST ENTRY STEP)
  // =========================================================================

  const showBackButton = useMemo(() => {
    if (showAllSettings) return false;
    if (configuringExtraTab) {
      // Inside Step 3's open-tab mini-pipeline, Back is always available (returns to Step 1 or Step 3)
      return true;
    }
    if (step === primaryEntryStep) return false;
    return true;
  }, [showAllSettings, configuringExtraTab, step, primaryEntryStep]);

  const handleBack = () => {
    if (isAnyBlockingWork) return;
    setStep1Error(null);
    setStep2Error(null);
    setStep3Error(null);
    setStep4Error(null);
    setFinalError(null);

    if (configuringExtraTab) {
      if (step === 2 && configuringExtraTab.numPages > 1) {
        setStep(1);
        return;
      }
      // Return to Step 3 canceling current extra tab config
      setConfiguringExtraTab(null);
      setRoutedOpenTabNotice(null);
      setPendingTabQueue([]);
      setStep(3);
      return;
    }

    if (step === 'final') {
      if (didEnterStep4 && losslessTotalBytes >= OVER_LIMIT_BYTES) {
        setStep(4);
      } else {
        setStep(3);
      }
      return;
    }
    if (step === 4) {
      losslessAbortRef.current?.abort();
      bgCompressionAbortRef.current?.abort();
      strongGrayAbortRef.current?.abort();
      setStep(3);
      return;
    }
    if (step === 3) {
      // Restore primary Step 2 fields
      const primaryAtt = attachments.find((a) => a.isPrimary);
      if (primaryAtt) {
        setStep2FileName(primaryAtt.name);
        setStep2Folder(primaryAtt.savedDir ?? dirnameFromPath(primaryAtt.savedPath) ?? null);
        if (primaryAtt.scope) setActiveScope(primaryAtt.scope);
      }
      setStep2SavedReadyToContinue(false);
      setStep2MismatchWarning(null);
      setStep(2);
      return;
    }
    if (step === 2 && primaryTargetDescriptor.numPages > 1) {
      setStep(1);
    }
  };

  const handleRequestClose = () => {
    if (isAnyBlockingWork) return;
    losslessAbortRef.current?.abort();
    bgCompressionAbortRef.current?.abort();
    strongGrayAbortRef.current?.abort();
    onClose();
  };

  const fileCount = stagedFiles.length;
  const copyButtonLabel = useMemo(() => {
    if (finalStepEntrySource === 'fast-track') {
      return `${fileCount} ${fileCount === 1 ? 'File' : 'Files'} already copied!`;
    }
    if (copiedToClipboard) {
      return `Copied ${fileCount} ${fileCount === 1 ? 'File' : 'Files'} to Clipboard (Ctrl+V pastes ${fileCount} ${fileCount === 1 ? 'attachment' : 'attachments'} in Email)`;
    }
    return `Copy ${fileCount} ${fileCount === 1 ? 'File' : 'Files'} to Clipboard (Ctrl+V pastes ${fileCount} ${fileCount === 1 ? 'attachment' : 'attachments'} in Email)`;
  }, [finalStepEntrySource, copiedToClipboard, fileCount]);

  // =========================================================================
  // SPECS PANEL RENDERER (BASIC & STRONG)
  // =========================================================================

  const renderSpecsPanel = (tier: 'basic' | 'strong', specs: AggregatedSpecs, isRunning: boolean) => {
    const qualityLabel = tier === 'basic' ? 'High (82%)' : 'Medium (70%)';
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="mt-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-700 space-y-1.5"
      >
        <div className="flex items-center justify-between border-b border-slate-200 pb-1.5 mb-1">
          <span className="font-semibold text-slate-900">
            {tier === 'basic' ? 'Basic Compression Specs' : 'Strong Compression Specs'}
          </span>
          {isRunning && (
            <span className="inline-flex items-center gap-1 text-blue-600 font-medium">
              <Loader2 className="w-3 h-3 animate-spin" />
              Measuring...
            </span>
          )}
        </div>
        <div className="grid grid-cols-[130px_1fr] gap-y-1 gap-x-2">
          <span className="text-slate-500">Image resolution</span>
          <span className="font-mono tabular-nums text-slate-900">
            {specs.maxInputPpi > 0
              ? `${specs.maxInputPpi} PPI → ${specs.targetPpi ?? (tier === 'basic' ? 175 : 125)} PPI`
              : `Target ${specs.targetPpi ?? (tier === 'basic' ? 175 : 125)} PPI (no high-res rasters)`}
          </span>

          <span className="text-slate-500">JPEG quality</span>
          <span className="font-mono tabular-nums text-slate-900">
            {qualityLabel}
            {specs.grayscaleApplied ? ' · Grayscale' : ''}
          </span>

          <span className="text-slate-500">Images</span>
          <span className="font-mono tabular-nums text-slate-900">
            {specs.imagesEvaluated} evaluated → {specs.imagesCompressed} compressed
          </span>

          <span className="text-slate-500">Metadata stripped</span>
          <span className="text-slate-900">
            {specs.metadataRemoved.length > 0 ? specs.metadataRemoved.join(', ') : 'None found'}
          </span>

          <span className="text-slate-500">Embedded files</span>
          <span className="font-mono tabular-nums text-slate-900">
            {specs.attachmentsCountBefore} ({formatMb(specs.attachmentsBytesBefore)}) →{' '}
            {specs.attachmentsRemovedCount} removed ({formatMb(specs.attachmentsRemovedBytes)})
          </span>
        </div>
        <p className="pt-1.5 mt-1 border-t border-slate-200 text-[11px] text-slate-600 leading-snug">
          HezPDF editing will be removed for size ({formatMb(specs.hezProjectBytesRemoved)}), but
          you will not have to save it that way.
        </p>
      </div>
    );
  };

  // =========================================================================
  // ALL SETTINGS SINGLE-SCREEN OVERVIEW
  // =========================================================================

  const renderAllSettingsView = () => {
    const canPickMultiPageScope = primaryTargetDescriptor.numPages > 1;
    const renameCompatible =
      activeScope.kind === 'all' && Boolean(primaryDocPath) && isFilenameEdited;
    const compressionRelevant =
      losslessTotalBytes >= OVER_LIMIT_BYTES || originalTotalBytes >= OVER_LIMIT_BYTES;
    const grayscaleCompatible = selectedCompression === 'strong';

    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h4 className="text-xs font-semibold text-slate-900">All Settings Overview</h4>
            <p className="text-[11px] text-slate-500">
              Review every step in order. Options unavailable for your current choices are dimmed.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowAllSettings(false)}
            className="text-xs font-medium text-blue-600 hover:text-blue-800 cursor-pointer"
          >
            Back to Step View
          </button>
        </div>

        {/* Step 1 Summary */}
        <div className="rounded-lg border border-slate-200 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-900">1. What Are You Sending?</span>
            {canPickMultiPageScope ? (
              <button
                type="button"
                onClick={() => {
                  setConfiguringExtraTab(null);
                  setShowAllSettings(false);
                  setStep(1);
                }}
                className="text-[11px] font-medium text-blue-600 hover:underline cursor-pointer"
              >
                Edit Step 1
              </button>
            ) : (
              <span className="text-[11px] text-slate-400">1-page PDF (auto-skipped)</span>
            )}
          </div>
          <div className="grid grid-cols-2 gap-1.5 text-xs">
            <div
              className={`px-2.5 py-1.5 rounded border ${
                activeScope.kind === 'all'
                  ? 'border-blue-500 bg-blue-50/70 text-blue-900 font-medium'
                  : 'border-slate-200 text-slate-600'
              }`}
            >
              All pages ({primaryTargetDescriptor.numPages})
            </div>
            <div
              className={`px-2.5 py-1.5 rounded border ${
                !canPickMultiPageScope
                  ? 'border-slate-200 bg-slate-50 text-slate-400 opacity-50'
                  : activeScope.kind === 'current'
                  ? 'border-blue-500 bg-blue-50/70 text-blue-900 font-medium'
                  : 'border-slate-200 text-slate-600'
              }`}
            >
              Current page (Page {primaryTargetDescriptor.currentPage})
            </div>
            <div
              className={`px-2.5 py-1.5 rounded border ${
                !canPickMultiPageScope || nonEmptyQueues.length === 0
                  ? 'border-slate-200 bg-slate-50 text-slate-400 opacity-50'
                  : activeScope.kind === 'queue'
                  ? 'border-blue-500 bg-blue-50/70 text-blue-900 font-medium'
                  : 'border-slate-200 text-slate-600'
              }`}
            >
              Page Queue{nonEmptyQueues.length === 0 ? ' (empty)' : ` (${nonEmptyQueues[0].name})`}
            </div>
            <div
              className={`px-2.5 py-1.5 rounded border ${
                !canPickMultiPageScope
                  ? 'border-slate-200 bg-slate-50 text-slate-400 opacity-50'
                  : activeScope.kind === 'custom'
                  ? 'border-blue-500 bg-blue-50/70 text-blue-900 font-medium'
                  : 'border-slate-200 text-slate-600'
              }`}
            >
              These pages{activeScope.kind === 'custom' ? `: ${activeScope.label}` : ''}
            </div>
          </div>
        </div>

        {/* Step 2 Summary */}
        <div className="rounded-lg border border-slate-200 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-900">2. Name, Location &amp; Save</span>
            <button
              type="button"
              onClick={() => {
                setConfiguringExtraTab(null);
                setShowAllSettings(false);
                setStep(2);
              }}
              className="text-[11px] font-medium text-blue-600 hover:underline cursor-pointer"
            >
              Edit Step 2
            </button>
          </div>
          <div className="space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 shrink-0">Filename</span>
              <span className="font-mono text-slate-900 truncate">{step2FileName}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 shrink-0">Folder</span>
              <span className="font-mono text-slate-700 truncate">
                {folderCrumbs.length > 0
                  ? folderCrumbs.map((c) => c.label).join(' › ')
                  : 'Not yet chosen'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 pt-1">
              <div
                className={`px-2.5 py-1.5 rounded border ${
                  !renameCompatible
                    ? 'border-slate-200 bg-slate-50 text-slate-400 opacity-50'
                    : step2EditMode === 'rename'
                    ? 'border-blue-500 bg-blue-50/70 text-blue-900 font-medium'
                    : 'border-slate-200 text-slate-600'
                }`}
              >
                Rename original file
              </div>
              <div
                className={`px-2.5 py-1.5 rounded border ${
                  !renameCompatible && activeScope.kind === 'all'
                    ? 'border-slate-200 bg-slate-50 text-slate-400 opacity-50'
                    : step2EditMode === 'save-copy' || activeScope.kind !== 'all'
                    ? 'border-blue-500 bg-blue-50/70 text-blue-900 font-medium'
                    : 'border-slate-200 text-slate-600'
                }`}
              >
                Save a Copy
              </div>
            </div>
          </div>
        </div>

        {/* Step 3 Summary */}
        <div className="rounded-lg border border-slate-200 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-900">
              3. Attachments ({attachments.length})
            </span>
            <button
              type="button"
              onClick={() => {
                setConfiguringExtraTab(null);
                setShowAllSettings(false);
                setStep(3);
              }}
              className="text-[11px] font-medium text-blue-600 hover:underline cursor-pointer"
            >
              Edit Step 3
            </button>
          </div>
          <div className="space-y-1">
            {attachments.map((att) => (
              <div
                key={att.id}
                className="flex items-center justify-between gap-2 text-xs py-1 border-b border-slate-100 last:border-b-0"
              >
                <span className="truncate text-slate-800">{att.name}</span>
                <span className="font-mono tabular-nums text-slate-500 shrink-0">
                  {formatMb(att.originalSizeBytes)}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Step 4 Summary */}
        <div className="rounded-lg border border-slate-200 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-900">4. Compression</span>
            <span className="text-[11px] font-mono tabular-nums text-slate-500">
              {compressionRelevant ? 'Over 20.00 MB' : 'Under 20.00 MB (Lossless auto)'}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1.5 text-xs">
            <button
              type="button"
              disabled={!compressionRelevant}
              onClick={() => setSelectedCompression('basic')}
              className={`px-2.5 py-1.5 rounded border text-left ${
                !compressionRelevant
                  ? 'border-slate-200 bg-slate-50 text-slate-400 opacity-50 cursor-not-allowed'
                  : selectedCompression === 'basic'
                  ? 'border-blue-500 bg-blue-50/70 text-blue-900 font-medium cursor-pointer'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer'
              }`}
            >
              Basic (175 PPI · High JPEG)
            </button>
            <button
              type="button"
              disabled={!compressionRelevant}
              onClick={() => setSelectedCompression('strong')}
              className={`px-2.5 py-1.5 rounded border text-left ${
                !compressionRelevant
                  ? 'border-slate-200 bg-slate-50 text-slate-400 opacity-50 cursor-not-allowed'
                  : selectedCompression === 'strong'
                  ? 'border-blue-500 bg-blue-50/70 text-blue-900 font-medium cursor-pointer'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer'
              }`}
            >
              Strong (125 PPI · Med JPEG)
            </button>
            <button
              type="button"
              disabled={!compressionRelevant || !grayscaleCompatible}
              onClick={() => handleSelectStrongColorAnswer(strongKeepColor === false ? true : false)}
              className={`px-2.5 py-1.5 rounded border text-left ${
                !compressionRelevant || !grayscaleCompatible
                  ? 'border-slate-200 bg-slate-50 text-slate-400 opacity-50 cursor-not-allowed'
                  : strongKeepColor === false
                  ? 'border-blue-500 bg-blue-50/70 text-blue-900 font-medium cursor-pointer'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer'
              }`}
            >
              Grayscale mode ({strongKeepColor === false ? 'On' : 'Off'})
            </button>
            <button
              type="button"
              disabled={!compressionRelevant}
              onClick={() => setSelectedCompression('cloud')}
              className={`px-2.5 py-1.5 rounded border text-left ${
                !compressionRelevant
                  ? 'border-slate-200 bg-slate-50 text-slate-400 opacity-50 cursor-not-allowed'
                  : selectedCompression === 'cloud'
                  ? 'border-blue-500 bg-blue-50/70 text-blue-900 font-medium cursor-pointer'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer'
              }`}
            >
              Don&apos;t compress (Cloud upload)
            </button>
          </div>
        </div>
      </div>
    );
  };

  // =========================================================================
  // RENDER
  // =========================================================================

  return (
    <OverlayPortal id={`email-compress-modal-${activeTabId}`}>
      {({ zIndex, bringToFront }) => (
        <div
          onPointerDownCapture={bringToFront}
          style={{ zIndex: Math.max(zIndex, OVERLAY_TIER_Z.BASE) }}
          className={`fixed top-[44px] inset-x-0 bottom-0 bg-slate-900/45 backdrop-blur-[1px] flex items-center justify-center p-4 ${
            isVisible ? '' : 'hidden'
          }`}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={`hez-email-compress-title-${activeTabId}`}
            className="w-full max-w-xl max-h-[calc(100vh-76px)] bg-white rounded-xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden"
          >
            {/* PERSISTENT TOP HEADER (EVERY STEP) */}
            <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-200 bg-slate-50">
              <div className="flex items-center gap-2 min-w-0">
                <Mail className="w-4 h-4 text-blue-600 shrink-0" />
                <h3
                  id={`hez-email-compress-title-${activeTabId}`}
                  className="text-sm font-semibold text-slate-900 truncate"
                >
                  Email &amp; Compress PDF
                </h3>
                {configuringExtraTab && (
                  <span className="text-[11px] text-blue-700 font-medium truncate">
                    · Adding {configuringExtraTab.originalFileName}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={isAnyBlockingWork}
                  onClick={() => setShowAllSettings((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 ${
                    showAllSettings
                      ? 'bg-blue-600 border-blue-600 text-white'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <SlidersHorizontal className="w-3 h-3" />
                  <span>All Settings</span>
                </button>
                <button
                  type="button"
                  disabled={isAnyBlockingWork}
                  onClick={() => void handleFastTrackFinalStep()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-md border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40"
                >
                  {isFastTracking ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <FastForward className="w-3 h-3" />
                  )}
                  <span>Final Step</span>
                </button>
                <button
                  type="button"
                  disabled={isAnyBlockingWork}
                  onClick={handleRequestClose}
                  aria-label="Close Email & Compress PDF modal"
                  className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-200/70 transition-colors disabled:opacity-40 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* SCROLLABLE BODY */}
            <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
              {showAllSettings ? (
                renderAllSettingsView()
              ) : (
                <>
                  {/* Routed Open-Tab notice (when adding from PC matched an open tab) */}
                  {routedOpenTabNotice && (step === 1 || step === 2) && (
                    <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900 flex items-start gap-2">
                      <FileText className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                      <span>{routedOpenTabNotice}</span>
                    </div>
                  )}

                  {/* ============================================================ */}
                  {/* STEP 1 — WHAT ARE YOU SENDING? (SINGLE-CLICK INSTANT ADVANCE) */}
                  {/* ============================================================ */}
                  {step === 1 && (
                    <div className="space-y-3">
                      <div>
                        <h4 className="text-sm font-semibold text-slate-900">
                          What are you sending?
                        </h4>
                        <p className="text-xs text-slate-500 mt-0.5 truncate">
                          {activeTarget.originalFileName} · {activeTarget.numPages} pages ·{' '}
                          <span className="font-mono tabular-nums">
                            {formatMb(activeTarget.pdfBytes.byteLength)}
                          </span>
                        </p>
                      </div>

                      <div className="space-y-2">
                        {/* All pages */}
                        <button
                          type="button"
                          onClick={handleSelectScopeAll}
                          className="w-full flex items-center justify-between gap-3 px-3.5 py-3 rounded-lg border border-slate-200 bg-white hover:border-blue-400 hover:bg-blue-50/50 text-left transition-colors cursor-pointer group"
                        >
                          <div>
                            <div className="text-xs font-semibold text-slate-900 group-hover:text-blue-800">
                              All pages
                            </div>
                            <div className="text-[11px] text-slate-500 tabular-nums">
                              {activeTarget.numPages} pages
                            </div>
                          </div>
                          <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-blue-600 shrink-0" />
                        </button>

                        {/* Current page */}
                        <button
                          type="button"
                          onClick={handleSelectScopeCurrent}
                          className="w-full flex items-center justify-between gap-3 px-3.5 py-3 rounded-lg border border-slate-200 bg-white hover:border-blue-400 hover:bg-blue-50/50 text-left transition-colors cursor-pointer group"
                        >
                          <div>
                            <div className="text-xs font-semibold text-slate-900 group-hover:text-blue-800">
                              Current page
                            </div>
                            <div className="text-[11px] text-slate-500 tabular-nums">
                              Page {activeTarget.currentPage}
                            </div>
                          </div>
                          <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-blue-600 shrink-0" />
                        </button>

                        {/* Page Queue(s) — only shown if non-empty */}
                        {nonEmptyQueues.map((q) => (
                          <button
                            key={q.id}
                            type="button"
                            onClick={() => handleSelectScopeQueue(q)}
                            className="w-full flex items-center justify-between gap-3 px-3.5 py-3 rounded-lg border border-slate-200 bg-white hover:border-blue-400 hover:bg-blue-50/50 text-left transition-colors cursor-pointer group"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-slate-900 group-hover:text-blue-800 flex items-center gap-1.5">
                                <Layers className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                                <span className="truncate">Page Queue: {q.name}</span>
                              </div>
                              <div className="text-[11px] text-slate-500 tabular-nums">
                                {q.pages.length} {q.pages.length === 1 ? 'page' : 'pages'}
                              </div>
                            </div>
                            <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-blue-600 shrink-0" />
                          </button>
                        ))}

                        {/* These pages: inline range input + Enter/arrow trigger */}
                        <div className="rounded-lg border border-slate-200 bg-white px-3.5 py-3 space-y-2">
                          <div className="text-xs font-semibold text-slate-900">These pages:</div>
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={customRangeInput}
                              onChange={(e) => {
                                setCustomRangeInput(e.target.value);
                                if (step1Error) setStep1Error(null);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleSelectScopeCustom();
                                }
                              }}
                              placeholder="1-3, 5"
                              aria-label="Specific pages to send"
                              className="flex-1 px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-blue-500"
                            />
                            <button
                              type="button"
                              onClick={handleSelectScopeCustom}
                              aria-label="Send entered pages"
                              className="inline-flex items-center justify-center px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors cursor-pointer shrink-0"
                            >
                              <ArrowRight className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      </div>

                      {step1Error && (
                        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                          {step1Error}
                        </div>
                      )}
                    </div>
                  )}

                  {/* ============================================================ */}
                  {/* STEP 2 — NAME, LOCATION & SAVE                               */}
                  {/* ============================================================ */}
                  {step === 2 && (
                    <div className="space-y-4">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <h4 className="text-sm font-semibold text-slate-900">
                            Name, Location &amp; Save
                          </h4>
                          <p className="text-[11px] text-slate-500">
                            {activeScope.label}
                            {!isAllPagesScope ? ' · Saves as a new copy (open tab unchanged)' : ''}
                          </p>
                        </div>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                          {formatMb(activeTarget.pdfBytes.byteLength)}
                        </span>
                      </div>

                      {/* Mismatched Save As filename warning banner */}
                      {step2MismatchWarning && (
                        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                          <p className="leading-snug">{step2MismatchWarning}</p>
                        </div>
                      )}

                      {/* Inline Editable Filename */}
                      <div className="space-y-1">
                        <label
                          htmlFor={`hez-email-filename-${activeTabId}`}
                          className="block text-xs font-semibold text-slate-700"
                        >
                          Filename
                        </label>
                        <input
                          id={`hez-email-filename-${activeTabId}`}
                          type="text"
                          value={step2FileName}
                          disabled={step2Busy}
                          onChange={(e) => {
                            setStep2FileName(e.target.value);
                            setOverwriteTargetPath(null);
                            if (step2Error) setStep2Error(null);
                          }}
                          className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:border-blue-500 disabled:opacity-50"
                        />
                      </div>

                      {/* Rename vs Save a Copy branch (only for All pages + existing file + edited filename) */}
                      {showRenameVsCopyChoice && (
                        <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-2.5 space-y-2">
                          <div className="text-[11px] font-semibold text-slate-800">
                            Filename changed — how should we save?
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              disabled={step2Busy}
                              onClick={() => setStep2EditMode('rename')}
                              className={`px-3 py-2 rounded-md border text-left text-xs transition-colors cursor-pointer ${
                                step2EditMode === 'rename'
                                  ? 'bg-white border-blue-500 text-blue-900 font-semibold shadow-xs'
                                  : 'bg-white/60 border-slate-200 text-slate-700 hover:bg-white'
                              }`}
                            >
                              <div>Rename</div>
                              <div className="text-[10px] font-normal text-slate-500 mt-0.5">
                                Renames file on disk &amp; updates this tab
                              </div>
                            </button>
                            <button
                              type="button"
                              disabled={step2Busy}
                              onClick={() => setStep2EditMode('save-copy')}
                              className={`px-3 py-2 rounded-md border text-left text-xs transition-colors cursor-pointer ${
                                step2EditMode === 'save-copy'
                                  ? 'bg-white border-blue-500 text-blue-900 font-semibold shadow-xs'
                                  : 'bg-white/60 border-slate-200 text-slate-700 hover:bg-white'
                              }`}
                            >
                              <div>Save a Copy</div>
                              <div className="text-[10px] font-normal text-slate-500 mt-0.5">
                                Writes new copy &amp; leaves open tab as-is
                              </div>
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Folder Crumbs */}
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-slate-700">Folder</span>
                          <span className="text-[11px] text-slate-400">
                            Click any folder to Save As there
                          </span>
                        </div>

                        <div className="rounded-lg border border-slate-200 bg-slate-50/80 px-3 py-2.5">
                          {folderCrumbs.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1 text-xs">
                              {folderCrumbs.map((crumb, idx) => {
                                const isLast = idx === folderCrumbs.length - 1;
                                return (
                                  <React.Fragment key={`${crumb.fullPath}-${idx}`}>
                                    {idx > 0 && (
                                      <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                    )}
                                    <button
                                      type="button"
                                      disabled={step2Busy}
                                      title={`Save As in ${crumb.fullPath}`}
                                      onClick={() => void handleStep2SaveAsInDir(crumb.fullPath)}
                                      className={`transition-colors cursor-pointer disabled:opacity-50 ${
                                        isLast
                                          ? 'px-2.5 py-0.5 rounded-full bg-blue-50 border border-blue-200 text-blue-800 font-bold hover:bg-blue-100'
                                          : 'px-1.5 py-0.5 rounded text-slate-700 hover:bg-slate-200/70 hover:text-slate-900 font-medium'
                                      }`}
                                    >
                                      {crumb.label}
                                    </button>
                                  </React.Fragment>
                                );
                              })}
                            </div>
                          ) : (
                            <div className="text-xs text-slate-500">
                              No folder selected yet — click Pick Folder or drag a folder here.
                            </div>
                          )}
                        </div>

                        {/* Drag destination folder hint + ? diagram button */}
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                          <span>
                            Drag a destination folder onto this window to select where your file
                            will go
                          </span>
                          <button
                            type="button"
                            onClick={() => setShowExplorerHelp((v) => !v)}
                            aria-label="How to drag a folder from Windows Explorer"
                            title="How to drag a folder from Windows Explorer"
                            className="inline-flex items-center justify-center w-4 h-4 rounded-full text-slate-500 hover:text-blue-700 hover:bg-blue-50 cursor-pointer shrink-0"
                          >
                            <HelpCircle className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {showExplorerHelp && (
                          <ExplorerDragHintDiagram onClose={() => setShowExplorerHelp(false)} />
                        )}

                        {/* Dropped File (not folder) prompt */}
                        {droppedFilePrompt && (
                          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2">
                            <div className="flex items-start gap-2 text-xs text-amber-950">
                              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                              <div>
                                <div className="font-semibold">
                                  You imported a file, not a folder.
                                </div>
                                <div className="text-[11px] text-amber-900/90 mt-0.5 font-mono break-all">
                                  {droppedFilePrompt.fileName}
                                </div>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setStep2Folder(droppedFilePrompt.parentDir || null);
                                  setStep2FileName(droppedFilePrompt.fileName);
                                  setOverwriteTargetPath(droppedFilePrompt.filePath);
                                  setDroppedFilePrompt(null);
                                }}
                                className="px-3 py-1.5 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer"
                              >
                                Overwrite {droppedFilePrompt.fileName}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setStep2Folder(droppedFilePrompt.parentDir || null);
                                  setOverwriteTargetPath(null);
                                  setDroppedFilePrompt(null);
                                }}
                                className="px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium cursor-pointer"
                              >
                                Only use folder location
                              </button>
                            </div>
                          </div>
                        )}

                        {step2Notice && (
                          <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
                            {step2Notice}
                          </div>
                        )}

                        {step2Error && (
                          <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                            {step2Error}
                          </div>
                        )}

                        {/* Action buttons under crumbs */}
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <button
                            type="button"
                            disabled={step2Busy}
                            onClick={() => void handleStep2SaveAsInDir()}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                          >
                            <FolderOpen className="w-3.5 h-3.5 text-slate-600" />
                            <span>Pick Folder</span>
                          </button>

                          {step2SavedReadyToContinue ? (
                            <button
                              type="button"
                              disabled={step2Busy}
                              onClick={() => void handleStep2Save()}
                              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                            >
                              <span>Continue</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                          ) : isCleanSavedAllPages ? (
                            <>
                              <button
                                type="button"
                                disabled={step2Busy}
                                onClick={() => void handleStep2ContinueWithoutSaving()}
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                              >
                                <span>Continue</span>
                                <ArrowRight className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={step2Busy}
                                onClick={() => void handleStep2Save()}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                              >
                                <Save className="w-3.5 h-3.5" />
                                <span>Save</span>
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              disabled={step2Busy}
                              onClick={() => void handleStep2Save()}
                              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                            >
                              {step2Busy ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Save className="w-3.5 h-3.5" />
                              )}
                              <span>
                                {overwriteTargetPath
                                  ? 'Overwrite & Continue'
                                  : showRenameVsCopyChoice && step2EditMode === 'rename'
                                  ? 'Rename & Continue'
                                  : showRenameVsCopyChoice && step2EditMode === 'save-copy'
                                  ? 'Save a Copy'
                                  : 'Save'}
                              </span>
                            </button>
                          )}
                        </div>

                        {/* Subtle skip link for dirty / extracted / untitled files */}
                        {!isCleanSavedAllPages && !step2SavedReadyToContinue && (
                          <div className="pt-0.5">
                            <button
                              type="button"
                              disabled={step2Busy}
                              onClick={() => void handleStep2ContinueWithoutSaving()}
                              className="text-[11px] text-slate-500 hover:text-slate-800 underline underline-offset-2 cursor-pointer disabled:opacity-40"
                            >
                              Continue without saving to disk
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* ============================================================ */}
                  {/* STEP 3 — ADD MORE ATTACHMENTS?                               */}
                  {/* ============================================================ */}
                  {step === 3 && (
                    <div className="space-y-4">
                      <div className="space-y-1">
                        <h4 className="text-sm font-semibold text-slate-900">
                          Do you want to add any more attachments (PDFs, pics, anything)?
                        </h4>
                        <p className="text-[11px] text-slate-500">
                          Total currently queued:{' '}
                          <span className="font-mono tabular-nums font-medium text-slate-700">
                            {formatMb(originalTotalBytes)}
                          </span>
                        </p>
                      </div>

                      {/* Current Attachments List */}
                      <div className="rounded-lg border border-slate-200 divide-y divide-slate-100 bg-white">
                        {attachments.map((att) => (
                          <div
                            key={att.id}
                            className="flex items-center justify-between gap-2.5 px-3 py-2 text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {att.isPdf ? (
                                <FileText className="w-4 h-4 text-blue-600 shrink-0" />
                              ) : (
                                <FileIcon className="w-4 h-4 text-slate-500 shrink-0" />
                              )}
                              <div className="min-w-0">
                                <div className="font-medium text-slate-900 truncate">{att.name}</div>
                                {att.scope && (
                                  <div className="text-[10px] text-slate-500 truncate">
                                    {att.scope.label}
                                  </div>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-[11px] font-mono tabular-nums text-slate-600">
                                {formatMb(att.originalSizeBytes)}
                              </span>
                              {!att.isPrimary && (
                                <button
                                  type="button"
                                  disabled={step3Busy}
                                  onClick={() => handleRemoveAttachment(att.id)}
                                  aria-label={`Remove ${att.name}`}
                                  className="p-1 text-slate-400 hover:text-red-600 rounded hover:bg-red-50 cursor-pointer disabled:opacity-40"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>

                      {/* Yes / No (or Add More / Done once extra files are listed) */}
                      <div className="grid grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          disabled={step3Busy}
                          onClick={() => {
                            setShowAddSourceChoices((v) => !v);
                            setShowOpenTabList(false);
                          }}
                          className={`flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-lg border text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 ${
                            showAddSourceChoices
                              ? 'border-blue-500 bg-blue-50 text-blue-800'
                              : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>{extraAttachments.length > 0 ? 'Add More' : 'Yes'}</span>
                        </button>

                        <button
                          type="button"
                          disabled={step3Busy}
                          onClick={() => void handleFinishStep3()}
                          className="flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {step3Busy ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              <span>Preparing...</span>
                            </>
                          ) : (
                            <>
                              <span>{extraAttachments.length > 0 ? 'Done' : 'No'}</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </>
                          )}
                        </button>
                      </div>

                      {/* Source Picker: From Open Tab vs From PC */}
                      {showAddSourceChoices && (
                        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2.5">
                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              disabled={step3Busy}
                              onClick={() => setShowOpenTabList((v) => !v)}
                              className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-md border text-xs font-semibold transition-colors cursor-pointer ${
                                showOpenTabList
                                  ? 'border-blue-500 bg-blue-50 text-blue-800'
                                  : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-800'
                              }`}
                            >
                              <FileText className="w-3.5 h-3.5 text-blue-600" />
                              <span>From Open Tab</span>
                            </button>

                            <button
                              type="button"
                              disabled={step3Busy}
                              onClick={() => void handlePickFromPc()}
                              className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-semibold transition-colors cursor-pointer"
                            >
                              <Paperclip className="w-3.5 h-3.5 text-slate-600" />
                              <span>From PC</span>
                            </button>
                          </div>

                          {showOpenTabList && (
                            <div className="rounded-md border border-slate-200 bg-white divide-y divide-slate-100 max-h-44 overflow-y-auto">
                              {availableOpenTabs.length === 0 ? (
                                <div className="px-3 py-2.5 text-xs text-slate-500">
                                  No other open PDF tabs available.
                                </div>
                              ) : (
                                availableOpenTabs.map((tab) => (
                                  <button
                                    key={tab.id}
                                    type="button"
                                    onClick={() => handlePickFromOpenTab(tab)}
                                    className="w-full flex items-center justify-between gap-2 px-3 py-2 hover:bg-blue-50 text-left text-xs transition-colors cursor-pointer"
                                  >
                                    <div className="min-w-0">
                                      <div className="font-medium text-slate-900 truncate">
                                        {tab.fileName}
                                      </div>
                                      <div className="text-[10px] text-slate-500 tabular-nums">
                                        {tab.numPages} {tab.numPages === 1 ? 'page' : 'pages'}
                                        {tab.isDirty ? ' · Unsaved edits' : ''}
                                      </div>
                                    </div>
                                    <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0">
                                      {formatMb(tab.pdfBytes.byteLength)}
                                    </span>
                                  </button>
                                ))
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      <input
                        ref={browserFileInputRef}
                        type="file"
                        multiple
                        className="hidden"
                        onChange={(e) => void handleBrowserFilesSelected(e)}
                      />

                      {step3Error && (
                        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                          {step3Error}
                        </div>
                      )}
                    </div>
                  )}

                  {/* ============================================================ */}
                  {/* STEP 4 — COMPRESSION (OVER 20 MB)                            */}
                  {/* ============================================================ */}
                  {step === 4 && (
                    <div className="space-y-4">
                      {/* Top Progressive Status Line */}
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                        {losslessState.status === 'running' ? (
                          <div className="flex items-center gap-2 text-blue-700 font-medium">
                            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                            <span>Compressing...</span>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2 text-slate-800 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            <span className="tabular-nums">
                              Compressed ({formatMb(losslessSummaryBeforeBytes)} →{' '}
                              {formatMb(losslessSummaryAfterBytes)})
                            </span>
                          </div>
                        )}
                        {losslessState.status === 'done' && (
                          <span className="text-[11px] font-semibold text-amber-800">
                            Over 20.00 MB limit
                          </span>
                        )}
                      </div>

                      {losslessState.status === 'done' && (
                        <>
                          {/* Non-PDF dominance warning (PDFs < 5 MB while total >= 20 MB) */}
                          {showNonPdfDominanceWarning && (
                            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2 text-xs text-amber-950">
                              <div className="flex items-start gap-2">
                                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                                <div>
                                  <div className="font-semibold">
                                    Non-PDF attachments are driving the total over 20.00 MB
                                  </div>
                                  <p className="text-[11px] text-amber-900/90 mt-0.5 leading-snug">
                                    Your PDFs total only {formatMb(losslessPdfOnlyBytes)}, so
                                    compressing PDFs alone won&apos;t shrink these non-PDF files:
                                  </p>
                                </div>
                              </div>
                              <div className="rounded border border-amber-200 bg-white/80 divide-y divide-amber-100">
                                {nonPdfAttachments.map((f) => (
                                  <div
                                    key={f.id}
                                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]"
                                  >
                                    <span className="truncate font-medium text-slate-800">
                                      {f.name}
                                    </span>
                                    <span className="font-mono tabular-nums text-amber-900 shrink-0">
                                      {formatMb(f.originalSizeBytes)}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* Top file list: non-PDFs first, PDFs last with live original -> compressed MB */}
                          <div className="rounded-lg border border-slate-200 bg-white divide-y divide-slate-100">
                            {sortedStep4Attachments.map((att) => {
                              const preview = att.isPdf ? activePreviewResults[att.id] : undefined;
                              return (
                                <div
                                  key={att.id}
                                  className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    {att.isPdf ? (
                                      <FileText className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                                    ) : (
                                      <FileIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                    )}
                                    <span className="truncate text-slate-800 font-medium">
                                      {att.name}
                                    </span>
                                  </div>
                                  <span className="font-mono tabular-nums text-[11px] text-slate-600 shrink-0">
                                    {att.isPdf && preview ? (
                                      <>
                                        <span className="text-slate-400">
                                          {formatMb(att.originalSizeBytes)}
                                        </span>{' '}
                                        →{' '}
                                        <span className="font-semibold text-slate-900">
                                          {formatMb(preview.compressedSize)}
                                        </span>
                                      </>
                                    ) : (
                                      formatMb(att.originalSizeBytes)
                                    )}
                                  </span>
                                </div>
                              );
                            })}
                          </div>

                          {/* Option Cards */}
                          <div className="space-y-2.5">
                            {/* Basic Compression Card */}
                            {(() => {
                              const isSelected = selectedCompression === 'basic';
                              const fit =
                                basicTotalBytes !== null ? getEmailFitBadge(basicTotalBytes) : null;
                              const savedBytes =
                                basicTotalBytes !== null
                                  ? Math.max(0, originalTotalBytes - basicTotalBytes)
                                  : 0;
                              return (
                                <div
                                  onClick={() => setSelectedCompression('basic')}
                                  className={`rounded-lg border p-3 transition-colors cursor-pointer ${
                                    isSelected
                                      ? 'border-blue-500 bg-blue-50/40 ring-1 ring-blue-500/30'
                                      : 'border-slate-200 bg-white hover:border-slate-300'
                                  }`}
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="space-y-0.5">
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <span className="text-xs font-semibold text-slate-900">
                                          Basic Compression
                                        </span>
                                        {fit && (
                                          <span
                                            className={`px-2 py-0.5 text-[10px] font-semibold rounded-full border ${fit.className}`}
                                          >
                                            {fit.label}
                                          </span>
                                        )}
                                      </div>
                                      <p className="text-[11px] text-slate-600">
                                        Usually this is not noticeable.
                                      </p>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setOpenSpecsFor((prev) =>
                                          prev === 'basic' ? null : 'basic'
                                        );
                                      }}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-700 cursor-pointer shrink-0"
                                    >
                                      <span>Specs</span>
                                      {openSpecsFor === 'basic' ? (
                                        <ChevronUp className="w-3 h-3" />
                                      ) : (
                                        <ChevronDown className="w-3 h-3" />
                                      )}
                                    </button>
                                  </div>

                                  <div className="mt-2 flex items-center justify-between text-[11px] font-mono tabular-nums">
                                    {basicState.status === 'running' ? (
                                      <span className="inline-flex items-center gap-1.5 text-blue-600 font-sans">
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                        Calculating Basic size...
                                      </span>
                                    ) : basicTotalBytes !== null ? (
                                      <>
                                        <span className="text-slate-900 font-semibold">
                                          {formatMb(basicTotalBytes)}
                                        </span>
                                        <span className="text-emerald-700">
                                          Saves {formatMb(savedBytes)}
                                        </span>
                                      </>
                                    ) : (
                                      <span className="text-red-600 font-sans">
                                        {basicState.error || 'Unavailable'}
                                      </span>
                                    )}
                                  </div>

                                  {openSpecsFor === 'basic' &&
                                    renderSpecsPanel(
                                      'basic',
                                      basicSpecs,
                                      basicState.status === 'running'
                                    )}
                                </div>
                              );
                            })()}

                            {/* Strong Compression Card */}
                            {(() => {
                              const isSelected = selectedCompression === 'strong';
                              const fit =
                                strongTotalBytes !== null
                                  ? getEmailFitBadge(strongTotalBytes)
                                  : null;
                              const savedBytes =
                                strongTotalBytes !== null
                                  ? Math.max(0, originalTotalBytes - strongTotalBytes)
                                  : 0;
                              return (
                                <div
                                  onClick={() => setSelectedCompression('strong')}
                                  className={`rounded-lg border p-3 transition-colors cursor-pointer ${
                                    isSelected
                                      ? 'border-blue-500 bg-blue-50/40 ring-1 ring-blue-500/30'
                                      : 'border-slate-200 bg-white hover:border-slate-300'
                                  }`}
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="space-y-0.5">
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <span className="text-xs font-semibold text-slate-900">
                                          Strong Compression
                                        </span>
                                        {fit && (
                                          <span
                                            className={`px-2 py-0.5 text-[10px] font-semibold rounded-full border ${fit.className}`}
                                          >
                                            {fit.label}
                                          </span>
                                        )}
                                        {strongKeepColor === false && (
                                          <span className="px-2 py-0.5 text-[10px] font-semibold rounded-full border border-slate-300 bg-slate-100 text-slate-800">
                                            Grayscale mode on
                                          </span>
                                        )}
                                      </div>
                                      <p className="text-[11px] text-slate-600">
                                        This is noticeably low quality, but very small file size.
                                      </p>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setOpenSpecsFor((prev) =>
                                          prev === 'strong' ? null : 'strong'
                                        );
                                      }}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-700 cursor-pointer shrink-0"
                                    >
                                      <span>Specs</span>
                                      {openSpecsFor === 'strong' ? (
                                        <ChevronUp className="w-3 h-3" />
                                      ) : (
                                        <ChevronDown className="w-3 h-3" />
                                      )}
                                    </button>
                                  </div>

                                  <div className="mt-2 flex items-center justify-between text-[11px] font-mono tabular-nums">
                                    {activeStrongVariant.status === 'running' ? (
                                      <span className="inline-flex items-center gap-1.5 text-blue-600 font-sans">
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                        {strongKeepColor === false
                                          ? 'Running Strong in grayscale...'
                                          : 'Calculating Strong size...'}
                                      </span>
                                    ) : strongTotalBytes !== null ? (
                                      <>
                                        <span className="text-slate-900 font-semibold">
                                          {formatMb(strongTotalBytes)}
                                        </span>
                                        <span className="text-emerald-700">
                                          Saves {formatMb(savedBytes)}
                                        </span>
                                      </>
                                    ) : (
                                      <span className="text-slate-500 font-sans">
                                        {activeStrongVariant.error || 'Queued...'}
                                      </span>
                                    )}
                                  </div>

                                  {/* Strong color question when selected */}
                                  {isSelected && (
                                    <div
                                      onClick={(e) => e.stopPropagation()}
                                      className="mt-2.5 pt-2.5 border-t border-slate-200 flex items-center justify-between gap-2 flex-wrap"
                                    >
                                      <span className="text-xs font-medium text-slate-800">
                                        Does the PDF have any color you want to keep?
                                      </span>
                                      <div className="flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() => handleSelectStrongColorAnswer(true)}
                                          className={`px-3 py-1 rounded-md border text-xs font-semibold cursor-pointer transition-colors ${
                                            strongKeepColor === true
                                              ? 'bg-blue-600 border-blue-600 text-white'
                                              : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                                          }`}
                                        >
                                          Yes
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => handleSelectStrongColorAnswer(false)}
                                          className={`px-3 py-1 rounded-md border text-xs font-semibold cursor-pointer transition-colors ${
                                            strongKeepColor === false
                                              ? 'bg-slate-800 border-slate-800 text-white'
                                              : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                                          }`}
                                        >
                                          No
                                        </button>
                                      </div>
                                    </div>
                                  )}

                                  {openSpecsFor === 'strong' &&
                                    renderSpecsPanel(
                                      'strong',
                                      strongSpecs,
                                      activeStrongVariant.status === 'running'
                                    )}
                                </div>
                              );
                            })()}

                            {/* Don't compress — cloud upload */}
                            <button
                              type="button"
                              disabled={step4Busy}
                              onClick={() => {
                                setSelectedCompression('cloud');
                                void handleProceedFromStep4('cloud');
                              }}
                              className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border border-slate-200 bg-white hover:border-slate-400 hover:bg-slate-50 text-left transition-colors cursor-pointer disabled:opacity-40"
                            >
                              <div>
                                <div className="text-xs font-semibold text-slate-800">
                                  Don&apos;t compress — I will upload to the cloud
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  Keeps lossless quality ({formatMb(losslessTotalBytes)}) and
                                  proceeds to Final Step
                                </div>
                              </div>
                              <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
                            </button>
                          </div>
                        </>
                      )}

                      {step4Error && (
                        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                          {step4Error}
                        </div>
                      )}
                    </div>
                  )}

                  {/* ============================================================ */}
                  {/* FINAL STEP — MINIMAL READY-TO-ATTACH SCREEN                  */}
                  {/* ============================================================ */}
                  {step === 'final' && (
                    <div className="space-y-4">
                      {/* Header */}
                      <div className="flex items-center justify-between gap-2">
                        <h4 className="text-sm font-semibold text-slate-900">
                          Ready to Attach ({fileCount} {fileCount === 1 ? 'file' : 'files'})
                        </h4>
                        {fileCount >= 2 && (
                          <span className="text-xs font-mono tabular-nums font-semibold text-slate-700">
                            Total: {formatMb(stagedTotalBytes)}
                          </span>
                        )}
                      </div>

                      {/* Compact Monospace File Row(s) — trimmed saved path + MB, NO Compressed pill */}
                      <div className="rounded-lg border border-slate-200 bg-slate-50 divide-y divide-slate-200/80 overflow-hidden">
                        {stagedFiles.map((f) => (
                          <div
                            key={f.id}
                            className="flex items-center justify-between gap-3 px-3 py-2 font-mono text-[11px]"
                          >
                            <span
                              className="text-slate-800 truncate select-all"
                              title={f.displayPath}
                            >
                              {f.displayPath}
                            </span>
                            <span className="text-slate-600 tabular-nums shrink-0">
                              {formatMb(f.sizeBytes)}
                            </span>
                          </div>
                        ))}
                      </div>

                      {/* Blue Copy Button */}
                      {canDesktopCopy ? (
                        <button
                          type="button"
                          onClick={() => void handleCopyToClipboard()}
                          className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer"
                        >
                          {finalStepEntrySource === 'fast-track' || copiedToClipboard ? (
                            <Check className="w-4 h-4 shrink-0" />
                          ) : (
                            <Copy className="w-4 h-4 shrink-0" />
                          )}
                          <span>{copyButtonLabel}</span>
                        </button>
                      ) : (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleDownloadStaged()}
                            className="flex-1 flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer"
                          >
                            <Download className="w-4 h-4 shrink-0" />
                            <span>
                              Download {fileCount} {fileCount === 1 ? 'File' : 'Files'}
                            </span>
                          </button>
                          {canUseWebShare && (
                            <button
                              type="button"
                              onClick={() => void handleWebShare()}
                              className="inline-flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold cursor-pointer"
                            >
                              <Share2 className="w-4 h-4 shrink-0" />
                              <span>Share</span>
                            </button>
                          )}
                        </div>
                      )}

                      {/* Drag Box (onMouseDown + 5px threshold, NO HTML5 draggable) */}
                      <div
                        onMouseDown={handleDragBoxMouseDown}
                        className={`rounded-xl border-2 border-dashed px-4 py-6 text-center select-none transition-colors ${
                          canDesktopDrag
                            ? isDraggingOut
                              ? 'border-blue-500 bg-blue-50 cursor-grabbing'
                              : 'border-slate-300 bg-slate-50/80 hover:border-blue-400 hover:bg-blue-50/40 cursor-grab'
                            : 'border-slate-200 bg-slate-50/50 opacity-70'
                        }`}
                      >
                        <div className="flex items-center justify-center gap-2 text-xs font-semibold text-slate-800">
                          <GripVertical className="w-4 h-4 text-slate-400 shrink-0" />
                          <span>
                            {fileCount === 1
                              ? 'Drag this file onto any compose window to attach.'
                              : `Drag these ${fileCount} files onto any compose window to attach.`}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-slate-500">
                          Also works for uploading files to websites/cloud.
                        </p>
                      </div>

                      {/* Save Compressed Copy Banner — ONLY if Basic/Strong compression was run */}
                      {hasLossyCompressedOutput && (
                        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 flex items-center justify-between gap-3">
                          <p className="text-[11px] text-slate-700 leading-snug">
                            The uncompressed file is saved at the location above; if you&apos;d like
                            the compressed (uneditable) file saved, click here before closing.
                          </p>
                          <button
                            type="button"
                            disabled={isSavingCompressedCopy}
                            onClick={() => void handleSaveCompressedCopyClick()}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
                          >
                            {isSavingCompressedCopy ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Save className="w-3 h-3" />
                            )}
                            <span>Save Compressed Copy...</span>
                          </button>
                        </div>
                      )}

                      {finalError && (
                        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                          {finalError}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* FOOTER */}
            {(showBackButton ||
              step === 'final' ||
              (step === 4 && losslessState.status === 'done') ||
              showAllSettings) && (
              <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-2.5 border-t border-slate-200 bg-slate-50">
                <div>
                  {showBackButton && (
                    <button
                      type="button"
                      disabled={isAnyBlockingWork}
                      onClick={handleBack}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium text-slate-700 hover:bg-slate-200/70 transition-colors cursor-pointer disabled:opacity-40"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>Back</span>
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {showAllSettings && (
                    <button
                      type="button"
                      onClick={() => setShowAllSettings(false)}
                      className="px-4 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer"
                    >
                      Done Reviewing
                    </button>
                  )}

                  {!showAllSettings && step === 4 && losslessState.status === 'done' && (
                    <button
                      type="button"
                      disabled={
                        step4Busy ||
                        (selectedCompression === 'basic' && basicState.status === 'running') ||
                        (selectedCompression === 'strong' &&
                          activeStrongVariant.status === 'running')
                      }
                      onClick={() => void handleProceedFromStep4()}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40"
                    >
                      {step4Busy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : null}
                      <span>Continue</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}

                  {!showAllSettings && step === 'final' && (
                    <button
                      type="button"
                      disabled={isAnyBlockingWork}
                      onClick={handleRequestClose}
                      className="px-4 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40"
                    >
                      Done
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </OverlayPortal>
  );
};
