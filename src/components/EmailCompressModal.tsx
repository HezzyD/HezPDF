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
  Eye,
  FastForward,
  File as FileIcon,
  FileText,
  FolderOpen,
  GripVertical,
  HelpCircle,
  Image as ImageIcon,
  Layers,
  Loader2,
  Mail,
  Paperclip,
  Pencil,
  Plus,
  Save,
  Share2,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { MeasureSettings, OcrResultBlock, PageQueue, PdfAnnotation } from '../types/pdf';
import type { BlueprintSheetMeta } from '../utils/blueprintSheetIndex';
import { dirnameFromPath, getDesktopBridge } from '../utils/desktopBridge';
import {
  type CompressStandaloneImageResult,
  type PdfCompressionLevel,
  type PdfCompressionResult,
  type PdfSizeBreakdown,
  compressPdfDocument,
  compressStandaloneImage,
  isCompressibleImageFileName,
} from '../utils/pdfCompression';
import { parsePageRange } from '../utils/pdfOperations';
import { buildSmartExtractFilename } from '../utils/splitPdfExport';
import { OVERLAY_TIER_Z, OverlayPortal } from '../utils/uiStacking';
import { useDraggableModalWindow } from '../hooks/useDraggableModalWindow';
import { ModalResizeHandles } from '../hooks/useModalResize';
import { UiSnapTouchSeams } from './UiSnapSeamOverlay';
import {
  AttachmentPreviewModal,
  destroyPreviewPdfDoc,
  type PreviewAttachmentItem,
  type PreviewCachedDocSlot,
  type PreviewCompressionTier,
  type PreviewSourceContext,
} from './AttachmentPreviewModal';

const MB = 1024 * 1024;
const TINY_FILE_THRESHOLD_BYTES = 5 * 1024; // 5 KB
const OVER_LIMIT_BYTES = 20 * MB;
const SMART_FIT_LIMIT_BYTES = 24 * MB;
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
  pdfBytes: Uint8Array | null;
  fileSizeBytes?: number;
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
  sourcePdfBytes: Uint8Array | null;
  sourceFileSizeBytes?: number;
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
  onEnsureTabBytesSynced?: (tabId: string | null) => Promise<Uint8Array | null>;
  pageCacheBudgetMb?: number;
  onClose: () => void;
  onToast?: (message: string) => void;
}

interface TargetDocDescriptor {
  tabId: string;
  isPrimary: boolean;
  originalFileName: string;
  originalFilePath: string | null;
  pdfBytes: Uint8Array | null;
  fileSizeBytes?: number;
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
  /** True only when this attachment actually has a saved file on disk */
  isSavedToDisk?: boolean;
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
  imageResultsByAttachmentId: Record<string, CompressStandaloneImageResult>;
  error?: string;
}

interface StagedEmailFile {
  id: string;
  name: string;
  displayPath: string;
  savedPath: string | null;
  savedDir: string | null;
  isSavedToDisk: boolean;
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
  compressedPdfBytesTotal: number;
  sizeBreakdown: PdfSizeBreakdown;
}

function formatPagesAsRange(pages: number[]): string {
  if (!pages.length) return '';
  const sorted = Array.from(new Set(pages)).sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let end = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === end + 1) {
      end = sorted[i];
    } else {
      ranges.push(start === end ? `${start}` : `${start}-${end}`);
      start = sorted[i];
      end = sorted[i];
    }
  }
  ranges.push(start === end ? `${start}` : `${start}-${end}`);
  return ranges.join(', ');
}

function areScopesEqual(a?: ScopeSelection | null, b?: ScopeSelection | null): boolean {
  if (!a || !b) return false;
  if (a.kind !== b.kind) return false;
  if (a.pages === 'all' && b.pages === 'all') return true;
  if (Array.isArray(a.pages) && Array.isArray(b.pages)) {
    if (a.pages.length !== b.pages.length) return false;
    for (let i = 0; i < a.pages.length; i++) {
      if (a.pages[i] !== b.pages[i]) return false;
    }
    return true;
  }
  return false;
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

function toCompressedImageFileName(fileName: string): string {
  const trimmed = (fileName || 'image.jpg').trim() || 'image.jpg';
  if (/\.(png|webp|bmp)$/i.test(trimmed)) {
    return trimmed.replace(/\.(png|webp|bmp)$/i, '.jpg');
  }
  return trimmed;
}

/**
 * Rename-safe content signature for an attachment.
 * Excludes filename, folder, and saved path so renaming or saving in Step 2
 * never invalidates or restarts background compression.
 */
function getAttachmentContentSig(att: ConfiguredAttachment): string {
  if (att.kind === 'primary-pdf' || att.kind === 'tab-pdf') {
    const scopePart = att.scope
      ? att.scope.pages === 'all'
        ? 'all'
        : att.scope.pages.join(',')
      : 'all';
    const annotCount = att.annotations?.length ?? 0;
    return `tab::${att.id}::${att.tabId ?? ''}::${scopePart}::${annotCount}`;
  }
  return `ext::${att.id}::${att.isPdf ? 'pdf' : 'file'}::${att.originalSizeBytes}`;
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
  fallbackGrayscale: boolean,
  attachments: ConfiguredAttachment[]
): AggregatedSpecs {
  const emptyBreakdown: PdfSizeBreakdown = {
    vectorAndContentBytes: 0,
    imageBytesTotal: 0,
    skippedImageCount: 0,
    skippedImageBytes: 0,
    skippedImageReasons: {},
    fontBytes: 0,
    otherBytes: 0,
    otherTopCategories: [],
  };
  const entries = Object.entries(resultsByAttachmentId);
  if (entries.length === 0) {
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
      compressedPdfBytesTotal: 0,
      sizeBreakdown: emptyBreakdown,
    };
  }

  const attachmentsById = new Map<string, ConfiguredAttachment>();
  for (const att of attachments) {
    attachmentsById.set(att.id, att);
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
  let compressedPdfBytesTotal = 0;
  const skippedImageReasons: Record<string, { count: number; bytes: number }> = {};
  const otherCategoryTotals = new Map<string, { count: number; bytes: number }>();
  const sizeBreakdown: PdfSizeBreakdown = {
    vectorAndContentBytes: 0,
    imageBytesTotal: 0,
    skippedImageCount: 0,
    skippedImageBytes: 0,
    skippedImageReasons,
    fontBytes: 0,
    otherBytes: 0,
    otherTopCategories: [],
  };

  for (const [attId, r] of entries) {
    if (r.maxInputPpi > maxInputPpi) maxInputPpi = r.maxInputPpi;
    if (r.targetPpi !== null) targetPpi = r.targetPpi;
    if (r.jpegQuality !== null) jpegQuality = r.jpegQuality;
    if (r.grayscaleApplied) grayscaleApplied = true;
    imagesEvaluated += r.imagesEvaluated;
    imagesCompressed += r.imagesCompressed;
    let hezRemoved = r.hezProjectBytesRemoved;
    if (hezRemoved === 0) {
      const att = attachmentsById.get(attId);
      if (att && att.isPdf && (att.savedBytes || (att.annotations?.length ?? 0) > 0)) {
        hezRemoved = Math.max(
          0,
          (att.savedBytes?.byteLength ?? 0) - (att.workingBytes?.byteLength ?? 0)
        );
      }
    }
    hezProjectBytesRemoved += hezRemoved;
    for (const m of r.metadataRemoved) metaSet.add(m);
    attachmentsCountBefore += r.attachmentsCountBefore;
    attachmentsBytesBefore += r.attachmentsBytesBefore;
    attachmentsRemovedCount += r.attachmentsRemovedCount;
    attachmentsRemovedBytes += r.attachmentsRemovedBytes;
    compressedPdfBytesTotal += r.compressedSize;
    if (r.sizeBreakdown) {
      sizeBreakdown.vectorAndContentBytes += r.sizeBreakdown.vectorAndContentBytes;
      sizeBreakdown.imageBytesTotal += r.sizeBreakdown.imageBytesTotal;
      sizeBreakdown.skippedImageCount += r.sizeBreakdown.skippedImageCount;
      sizeBreakdown.skippedImageBytes += r.sizeBreakdown.skippedImageBytes;
      sizeBreakdown.fontBytes += r.sizeBreakdown.fontBytes;
      sizeBreakdown.otherBytes += r.sizeBreakdown.otherBytes;
      if (r.sizeBreakdown.skippedImageReasons) {
        for (const [reason, stats] of Object.entries(r.sizeBreakdown.skippedImageReasons)) {
          const prev = skippedImageReasons[reason];
          if (prev) {
            prev.count += stats.count;
            prev.bytes += stats.bytes;
          } else {
            skippedImageReasons[reason] = { count: stats.count, bytes: stats.bytes };
          }
        }
      }
      if (r.sizeBreakdown.otherTopCategories) {
        for (const cat of r.sizeBreakdown.otherTopCategories) {
          const prev = otherCategoryTotals.get(cat.label);
          if (prev) {
            prev.count += cat.count;
            prev.bytes += cat.bytes;
          } else {
            otherCategoryTotals.set(cat.label, { count: cat.count, bytes: cat.bytes });
          }
        }
      }
    }
  }

  sizeBreakdown.otherTopCategories = Array.from(otherCategoryTotals.entries())
    .map(([label, stats]) => ({ label, count: stats.count, bytes: stats.bytes }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 5);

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
    compressedPdfBytesTotal,
    sizeBreakdown,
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
  sourceFileSizeBytes,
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
  onEnsureTabBytesSynced,
  pageCacheBudgetMb = 512,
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

  const getTargetSizeBytes = (
    bytes: Uint8Array | null | undefined,
    fallbackSize?: number
  ): number => bytes?.byteLength ?? fallbackSize ?? 0;

  const primaryTargetDescriptor = useMemo<TargetDocDescriptor>(
    () => ({
      tabId: activeTabId,
      isPrimary: true,
      originalFileName: primaryDocName,
      originalFilePath: primaryDocPath,
      pdfBytes: sourcePdfBytes,
      fileSizeBytes: sourceFileSizeBytes,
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
      sourceFileSizeBytes,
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
      fileSizeBytes: tab.fileSizeBytes,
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

  // Active target for Steps 1 & 2: either primary doc or an extra open tab being added/edited from Step 3
  const [pendingTabQueue, setPendingTabQueue] = useState<TargetDocDescriptor[]>([]);
  const [configuringExtraTab, setConfiguringExtraTab] = useState<TargetDocDescriptor | null>(null);
  const [editingAttachmentId, setEditingAttachmentId] = useState<string | null>(null);
  const [editingExternalAttachment, setEditingExternalAttachment] =
    useState<ConfiguredAttachment | null>(null);
  const [routedOpenTabNotice, setRoutedOpenTabNotice] = useState<string | null>(null);
  const editInitialRef = useRef<{
    attachmentId: string;
    scope: ScopeSelection;
    fileName: string;
    folder: string | null;
  } | null>(null);

  const activeTarget: TargetDocDescriptor = configuringExtraTab ?? primaryTargetDescriptor;

  // Step 1 state
  const [activeScope, setActiveScope] = useState<ScopeSelection>(() => ({
    kind: 'all',
    pages: 'all',
    label: `All pages (${Math.max(1, numPages)})`,
  }));
  const [step1HasPreselection, setStep1HasPreselection] = useState<boolean>(false);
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
      savedDir: filePath ? dirnameFromPath(filePath) ?? null : null,
      isSavedToDisk: Boolean(filePath),
      scope: { kind: 'all', pages: 'all', label: `All pages (${Math.max(1, numPages)})` },
      workingBytes: sourcePdfBytes,
      savedBytes: null,
      annotations,
      defaultMeasureSettings,
      originalSizeBytes: getTargetSizeBytes(sourcePdfBytes, sourceFileSizeBytes),
    },
  ]);
  const [showAddSourceChoices, setShowAddSourceChoices] = useState<boolean>(false);
  const [showOpenTabList, setShowOpenTabList] = useState<boolean>(false);
  const [step3Busy, setStep3Busy] = useState<boolean>(false);
  const [step3Error, setStep3Error] = useState<string | null>(null);
  const [step3Notice, setStep3Notice] = useState<string | null>(null);
  const [modalDropNotice, setModalDropNotice] = useState<string | null>(null);
  const [isModalDragHovering, setIsModalDragHovering] = useState<boolean>(false);
  const browserDragDepthRef = useRef<number>(0);
  const browserFileInputRef = useRef<HTMLInputElement | null>(null);

  // Step 4 compression state
  const [losslessState, setLosslessState] = useState<CompressionVariantRecord>({
    status: 'idle',
    resultsByAttachmentId: {},
    imageResultsByAttachmentId: {},
  });
  const [basicState, setBasicState] = useState<CompressionVariantRecord>({
    status: 'idle',
    resultsByAttachmentId: {},
    imageResultsByAttachmentId: {},
  });
  const [strongColorState, setStrongColorState] = useState<CompressionVariantRecord>({
    status: 'idle',
    resultsByAttachmentId: {},
    imageResultsByAttachmentId: {},
  });
  const [strongGrayState, setStrongGrayState] = useState<CompressionVariantRecord>({
    status: 'idle',
    resultsByAttachmentId: {},
    imageResultsByAttachmentId: {},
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
  const isDraggingOutRef = useRef<boolean>(false);
  const lastDragOutEndAtRef = useRef<number>(0);
  const INTERNAL_ATTACHMENT_DRAG_SENTINEL = 'application/x-hezpdf-internal-attachment';
  const isInternalDragOutActive = useCallback((dt?: DataTransfer | null): boolean => {
    if (isDraggingOutRef.current) return true;
    if (Date.now() - lastDragOutEndAtRef.current < 400) return true;
    if (dt?.types && Array.from(dt.types).includes(INTERNAL_ATTACHMENT_DRAG_SENTINEL)) {
      return true;
    }
    return false;
  }, []);
  const [isSavingCompressedCopy, setIsSavingCompressedCopy] = useState<boolean>(false);
  const [isStagingFinalAdditions, setIsStagingFinalAdditions] = useState<boolean>(false);
  const [finalError, setFinalError] = useState<string | null>(null);

  // Attachment Preview modal state + single-slot RAM cache ref
  const [previewState, setPreviewState] = useState<{
    source: PreviewSourceContext;
    initialItemId: string | null;
    initialTier: PreviewCompressionTier;
  } | null>(null);
  const previewDocCacheRef = useRef<PreviewCachedDocSlot | null>(null);
  const stagedFilesRef = useRef<StagedEmailFile[]>(stagedFiles);
  stagedFilesRef.current = stagedFiles;

  // Step 1 silent drop queue (files dropped on Step 1 wait silently until Step 3)
  const [step1QueuedAttachments, setStep1QueuedAttachments] = useState<ConfiguredAttachment[]>([]);
  const [step1QueuedOpenTabs, setStep1QueuedOpenTabs] = useState<TargetDocDescriptor[]>([]);
  const step1QueuedAttachmentsRef = useRef<ConfiguredAttachment[]>(step1QueuedAttachments);
  step1QueuedAttachmentsRef.current = step1QueuedAttachments;
  const step1QueuedOpenTabsRef = useRef<TargetDocDescriptor[]>(step1QueuedOpenTabs);
  step1QueuedOpenTabsRef.current = step1QueuedOpenTabs;
  const totalStep1Queued = step1QueuedAttachments.length + step1QueuedOpenTabs.length;

  const losslessAbortRef = useRef<AbortController | null>(null);
  const bgCompressionAbortRef = useRef<AbortController | null>(null);
  const strongGrayAbortRef = useRef<AbortController | null>(null);
  const scopeBuildAbortRef = useRef<AbortController | null>(null);
  const dragGestureCleanupRef = useRef<(() => void) | null>(null);
  const step3AttachmentsRef = useRef<ConfiguredAttachment[]>(attachments);
  step3AttachmentsRef.current = attachments;
  const losslessStateRef = useRef<CompressionVariantRecord>(losslessState);
  losslessStateRef.current = losslessState;
  const basicStateRef = useRef<CompressionVariantRecord>(basicState);
  basicStateRef.current = basicState;
  const strongColorStateRef = useRef<CompressionVariantRecord>(strongColorState);
  strongColorStateRef.current = strongColorState;
  const strongGrayStateRef = useRef<CompressionVariantRecord>(strongGrayState);
  strongGrayStateRef.current = strongGrayState;

  // Rename-safe per-attachment pre-compression cache keyed by content signature
  const precompCacheRef = useRef<
    Map<
      string,
      {
        losslessPdf?: PdfCompressionResult;
        basicPdf?: PdfCompressionResult;
        strongColorPdf?: PdfCompressionResult;
        strongGrayPdf?: PdfCompressionResult;
        basicImg?: CompressStandaloneImageResult;
        strongColorImg?: CompressStandaloneImageResult;
        strongGrayImg?: CompressStandaloneImageResult;
      }
    >
  >(new Map());
  const lastPrecompListSigRef = useRef<string>('');
  const hasChosenPrimaryScopeRef = useRef<boolean>(numPages <= 1);
  const builtScopeCacheRef = useRef<{ key: string; built: EmailScopeBytesResult } | null>(null);
  const inFlightLosslessPromiseRef = useRef<Promise<{
    listSig: string;
    pdfResults: Record<string, PdfCompressionResult>;
    imageResults: Record<string, CompressStandaloneImageResult>;
    beforeTotal: number;
    afterTotal: number;
  } | null> | null>(null);
  const userPickedCompressionRef = useRef<boolean>(false);

  const destroyPreviewCachedDoc = useCallback(() => {
    const slot = previewDocCacheRef.current;
    if (slot) {
      previewDocCacheRef.current = null;
      destroyPreviewPdfDoc(slot);
    }
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      losslessAbortRef.current?.abort();
      bgCompressionAbortRef.current?.abort();
      strongGrayAbortRef.current?.abort();
      scopeBuildAbortRef.current?.abort();
      dragGestureCleanupRef.current?.();
      dragGestureCleanupRef.current = null;
      isDraggingOutRef.current = false;
      destroyPreviewCachedDoc();
    };
  }, [destroyPreviewCachedDoc]);

  // Ensure internal drag-out flag always resets on pointerup / dragend / drop
  useEffect(() => {
    if (!isDraggingOut) return;
    const handleGlobalDragOutEnd = () => {
      lastDragOutEndAtRef.current = Date.now();
      isDraggingOutRef.current = false;
      setIsDraggingOut(false);
    };
    window.addEventListener('pointerup', handleGlobalDragOutEnd, true);
    window.addEventListener('dragend', handleGlobalDragOutEnd, true);
    window.addEventListener('drop', handleGlobalDragOutEnd, true);
    return () => {
      window.removeEventListener('pointerup', handleGlobalDragOutEnd, true);
      window.removeEventListener('dragend', handleGlobalDragOutEnd, true);
      window.removeEventListener('drop', handleGlobalDragOutEnd, true);
    };
  }, [isDraggingOut]);

  // Modeless draggable & magnetic snapping window
  const {
    panelRef: modalPanelRef,
    touchingEdges: modalTouchingEdges,
    handleHeaderPointerDown,
    handleResizePointerDown,
    resetSize,
    panelPositionStyle,
  } = useDraggableModalWindow({
    id: `email-compress-modal-${activeTabId}`,
    open: isVisible,
    defaultSize: { width: 576, height: 560 },
    minWidth: 380,
    minHeight: 320,
    persistAnchor: false,
  });

  // Release cached preview PDF doc while this tab is hidden (preserving previewState so it reopens on return)
  useEffect(() => {
    if (!isVisible) {
      destroyPreviewCachedDoc();
    }
  }, [isVisible, destroyPreviewCachedDoc]);

  const isAnyBlockingWork =
    step2Busy ||
    step3Busy ||
    step4Busy ||
    isFastTracking ||
    isSavingCompressedCopy ||
    isStagingFinalAdditions;

  // Escape closes when visible & idle (never while Preview modal is open)
  useEffect(() => {
    if (!isVisible) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (previewState) return;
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
      destroyPreviewCachedDoc();
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isVisible,
    previewState,
    isAnyBlockingWork,
    showExplorerHelp,
    showAllSettings,
    destroyPreviewCachedDoc,
    onClose,
  ]);

  // Helper: initialize Step 2 fields for a chosen target & scope
  const prepareStep2ForTarget = useCallback(
    (target: TargetDocDescriptor, scope: ScopeSelection) => {
      const editInit =
        editingAttachmentId && editInitialRef.current?.attachmentId === editingAttachmentId
          ? editInitialRef.current
          : null;

      let suggested = target.originalFileName || 'Document.pdf';
      let folder = dirnameFromPath(target.originalFilePath) ?? null;

      if (editInit && areScopesEqual(editInit.scope, scope)) {
        suggested = editInit.fileName || suggested;
        folder = editInit.folder ?? folder;
      } else {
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
        if (editInit?.folder) {
          folder = editInit.folder;
        }
      }

      setActiveScope(scope);
      setStep1HasPreselection(false);
      setStep2FileName(suggested);
      setStep2Folder(folder);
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

      // Early background pre-compression for primary PDF as soon as scope is chosen in Step 1
      if (target.isPrimary) {
        hasChosenPrimaryScopeRef.current = true;
        scopeBuildAbortRef.current?.abort();
        const scopeBuildCtrl = new AbortController();
        scopeBuildAbortRef.current = scopeBuildCtrl;

        const outName = ensurePdfExt(suggested);
        if (scope.kind === 'all') {
          setAttachments((prev) => {
            const existingPrimary = prev.find((a) => a.isPrimary);
            const others = prev.filter((a) => !a.isPrimary);
            const resolvedSavedPath = existingPrimary?.savedPath ?? target.originalFilePath;
            const resolvedIsSaved = Boolean(existingPrimary?.isSavedToDisk ?? resolvedSavedPath);
            const nextPrimary: ConfiguredAttachment = {
              id: 'primary',
              isPrimary: true,
              isPdf: true,
              kind: 'primary-pdf',
              tabId: target.tabId,
              name: existingPrimary?.name || outName,
              savedPath: resolvedSavedPath,
              savedDir: resolvedIsSaved
                ? existingPrimary?.savedDir ?? dirnameFromPath(resolvedSavedPath) ?? folder
                : null,
              isSavedToDisk: resolvedIsSaved,
              scope,
              workingBytes: target.pdfBytes,
              savedBytes: existingPrimary?.savedBytes ?? null,
              annotations: target.annotations,
              defaultMeasureSettings: target.defaultMeasureSettings,
              originalSizeBytes: getTargetSizeBytes(target.pdfBytes, target.fileSizeBytes),
            };
            return [nextPrimary, ...others];
          });
        } else if (Array.isArray(scope.pages) && scope.pages.length > 0) {
          const scopeKey = `${target.tabId}::${scope.pages.join(',')}::${target.annotations.length}`;
          void (async () => {
            try {
              const cached =
                builtScopeCacheRef.current?.key === scopeKey
                  ? builtScopeCacheRef.current.built
                  : null;
              const built =
                cached ??
                (await onBuildScopeBytes({
                  tabId: target.tabId,
                  pages: scope.pages as number[],
                  outFileName: outName,
                }));
              if (scopeBuildCtrl.signal.aborted || !built) return;
              builtScopeCacheRef.current = { key: scopeKey, built };
              setAttachments((prev) => {
                const others = prev.filter((a) => !a.isPrimary);
                const nextPrimary: ConfiguredAttachment = {
                  id: 'primary',
                  isPrimary: true,
                  isPdf: true,
                  kind: 'primary-pdf',
                  tabId: target.tabId,
                  name: outName,
                  savedPath: null,
                  savedDir: null,
                  isSavedToDisk: false,
                  scope,
                  workingBytes: built.workingBytes,
                  savedBytes: built.exportBytes,
                  annotations: built.remappedAnnotations,
                  defaultMeasureSettings:
                    built.defaultMeasureSettings ?? target.defaultMeasureSettings,
                  originalSizeBytes: built.exportBytes.byteLength,
                };
                return [nextPrimary, ...others];
              });
            } catch {
              // Step 2 save/continue will build scope bytes on demand if background build failed
            }
          })();
        }
      }
    },
    [editingAttachmentId, onBuildScopeBytes]
  );

  // Start configuring an extra open tab (Step 1 -> Step 2 mini-pipeline; auto-skip Step 1 if 1 page)
  const beginExtraTabPipeline = useCallback(
    (target: TargetDocDescriptor, notice?: string | null) => {
      setEditingAttachmentId(null);
      setEditingExternalAttachment(null);
      editInitialRef.current = null;
      setConfiguringExtraTab(target);
      setRoutedOpenTabNotice(notice ?? null);
      setStep1HasPreselection(false);
      setCustomRangeInput('');
      setStep1Error(null);
      setStep3Notice(null);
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

  const trimmedCustomRange = customRangeInput.trim();
  const parsedCustomPages = useMemo(
    () =>
      trimmedCustomRange
        ? Array.from(new Set(parsePageRange(trimmedCustomRange, activeTarget.numPages))).sort(
            (a, b) => a - b
          )
        : [],
    [trimmedCustomRange, activeTarget.numPages]
  );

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

  const handleStep1ContinuePreselected = () => {
    if (activeScope.kind === 'custom') {
      if (customRangeInput.trim()) {
        handleSelectScopeCustom();
        return;
      }
    }
    setStep1Error(null);
    prepareStep2ForTarget(activeTarget, activeScope);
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

  const isExtractedOrUntitled =
    !isAllPagesScope ||
    !hasExistingFileOnDisk ||
    (activeTarget.isPrimary && primaryDocUntitled);

  // (Raw drop and native drag listeners are registered below so they have access to all steps & open-tab routing.)

  // Finalize Step 2 attachment and move to Step 3 (or next queued open tab)
  // Note: Rename-safe — does NOT invalidate cached compression when only name/folder/save-path changed.
  const commitConfiguredAttachmentAndAdvance = useCallback(
    (configured: ConfiguredAttachment) => {
      // Flush any files/open tabs silently queued on Step 1 across ALL Step 2 completion paths
      const queuedFiles = step1QueuedAttachmentsRef.current;
      const queuedTabs = step1QueuedOpenTabsRef.current;
      if (queuedFiles.length > 0) {
        step1QueuedAttachmentsRef.current = [];
        setStep1QueuedAttachments([]);
      }
      if (queuedTabs.length > 0) {
        step1QueuedOpenTabsRef.current = [];
        setStep1QueuedOpenTabs([]);
      }

      const mergeQueuedFiles = (baseList: ConfiguredAttachment[]): ConfiguredAttachment[] => {
        if (queuedFiles.length === 0) return baseList;
        const existingPaths = new Set(
          baseList.map((a) => normalizePathForCompare(a.savedPath)).filter(Boolean)
        );
        const existingNameSizes = new Set(
          baseList.map((a) => `${a.name.trim().toLowerCase()}::${a.originalSizeBytes}`)
        );
        const dedupedQueued = queuedFiles.filter((q) => {
          const norm = normalizePathForCompare(q.savedPath);
          const nameKey = `${q.name.trim().toLowerCase()}::${q.originalSizeBytes}`;
          if ((norm && existingPaths.has(norm)) || (!norm && existingNameSizes.has(nameKey))) {
            return false;
          }
          if (norm) existingPaths.add(norm);
          existingNameSizes.add(nameKey);
          return true;
        });
        return [...baseList, ...dedupedQueued];
      };

      const startNextQueuedTabOrStep3 = (existingTabIds: Set<string>) => {
        const combinedQueue: TargetDocDescriptor[] = [];
        const seenTabs = new Set<string>(existingTabIds);
        for (const t of [...pendingTabQueue, ...queuedTabs]) {
          if (seenTabs.has(t.tabId)) continue;
          seenTabs.add(t.tabId);
          combinedQueue.push(t);
        }
        if (combinedQueue.length > 0) {
          const [nextTab, ...restTabs] = combinedQueue;
          setPendingTabQueue(restTabs);
          beginExtraTabPipeline(
            nextTab,
            `"${nextTab.originalFileName}" is already open in HezPDF — choose pages, name & folder below.`
          );
          return;
        }
        setPendingTabQueue([]);
        setStep(3);
      };

      const currentAttachedTabIds = new Set<string>(
        step3AttachmentsRef.current
          .map((a) => a.tabId)
          .filter((id): id is string => Boolean(id))
      );
      if (configured.tabId) currentAttachedTabIds.add(configured.tabId);

      if (editingAttachmentId) {
        setAttachments((prev) => {
          const updated = prev.map((a) =>
            a.id === editingAttachmentId
              ? {
                  ...configured,
                  id: a.id,
                  isPrimary: a.isPrimary,
                }
              : a
          );
          return mergeQueuedFiles(updated);
        });
        setEditingAttachmentId(null);
        setEditingExternalAttachment(null);
        setConfiguringExtraTab(null);
        setRoutedOpenTabNotice(null);
        editInitialRef.current = null;
        startNextQueuedTabOrStep3(currentAttachedTabIds);
        return;
      }

      if (configuringExtraTab) {
        setAttachments((prev) => mergeQueuedFiles([...prev, configured]));
        setConfiguringExtraTab(null);
        setRoutedOpenTabNotice(null);
        startNextQueuedTabOrStep3(currentAttachedTabIds);
        return;
      }

      // Primary PDF completed Step 2
      setAttachments((prev) => {
        const others = prev.filter((a) => !a.isPrimary);
        return mergeQueuedFiles([{ ...configured, id: 'primary', isPrimary: true }, ...others]);
      });
      startNextQueuedTabOrStep3(currentAttachedTabIds);
    },
    [editingAttachmentId, configuringExtraTab, pendingTabQueue, beginExtraTabPipeline]
  );

  // Save edited attachment filename for an external PC file in Step 2 (updates row in place)
  const handleStep2SaveExternalEdit = () => {
    if (!editingExternalAttachment) return;
    const trimmed = step2FileName.trim();
    if (!trimmed) {
      setStep2Error('Please enter a filename.');
      return;
    }
    const finalName = editingExternalAttachment.isPdf ? ensurePdfExt(trimmed) : trimmed;
    commitConfiguredAttachmentAndAdvance({
      ...editingExternalAttachment,
      name: finalName,
    });
  };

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
          isSavedToDisk: Boolean(savedPath || savedDir),
          scope: activeScope,
          workingBytes: activeTarget.pdfBytes,
          savedBytes: res.savedBytes ?? null,
          annotations: activeTarget.annotations,
          defaultMeasureSettings: activeTarget.defaultMeasureSettings,
          originalSizeBytes: res.savedBytes
            ? res.savedBytes.byteLength
            : getTargetSizeBytes(activeTarget.pdfBytes, activeTarget.fileSizeBytes),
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
          isSavedToDisk: Boolean(savedPath || savedDir),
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
          isSavedToDisk: Boolean(savedPath || savedDir),
          scope: activeScope,
          workingBytes: activeTarget.pdfBytes,
          savedBytes: res.savedBytes ?? null,
          annotations: activeTarget.annotations,
          defaultMeasureSettings: activeTarget.defaultMeasureSettings,
          originalSizeBytes: res.savedBytes
            ? res.savedBytes.byteLength
            : getTargetSizeBytes(activeTarget.pdfBytes, activeTarget.fileSizeBytes),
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
          isSavedToDisk: Boolean(savedPath || savedDir),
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
        const hasDiskOriginal = Boolean(activeTarget.originalFilePath);
        commitConfiguredAttachmentAndAdvance({
          id: activeTarget.isPrimary ? 'primary' : `tab-${activeTarget.tabId}-${Date.now()}`,
          isPrimary: activeTarget.isPrimary,
          isPdf: true,
          kind: activeTarget.isPrimary ? 'primary-pdf' : 'tab-pdf',
          tabId: activeTarget.tabId,
          name: outName,
          savedPath: hasDiskOriginal ? activeTarget.originalFilePath : null,
          savedDir: hasDiskOriginal ? dirnameFromPath(activeTarget.originalFilePath) ?? null : null,
          isSavedToDisk: hasDiskOriginal,
          scope: activeScope,
          workingBytes: activeTarget.pdfBytes,
          savedBytes: null,
          annotations: activeTarget.annotations,
          defaultMeasureSettings: activeTarget.defaultMeasureSettings,
          originalSizeBytes: getTargetSizeBytes(activeTarget.pdfBytes, activeTarget.fileSizeBytes),
        });
      } else {
        const pages = Array.isArray(activeScope.pages) ? activeScope.pages : [activeTarget.currentPage];
        const scopeKey = `${activeTarget.tabId}::${pages.join(',')}::${activeTarget.annotations.length}`;
        const built =
          builtScopeCacheRef.current?.key === scopeKey
            ? builtScopeCacheRef.current.built
            : await onBuildScopeBytes({
                tabId: activeTarget.tabId,
                pages,
                outFileName: outName,
              });
        if (!built) {
          setStep2Error('Could not prepare extracted pages.');
          return;
        }
        builtScopeCacheRef.current = { key: scopeKey, built };
        commitConfiguredAttachmentAndAdvance({
          id: activeTarget.isPrimary ? 'primary' : `tab-${activeTarget.tabId}-${Date.now()}`,
          isPrimary: activeTarget.isPrimary,
          isPdf: true,
          kind: activeTarget.isPrimary ? 'primary-pdf' : 'tab-pdf',
          tabId: activeTarget.tabId,
          name: outName,
          savedPath: null,
          savedDir: null,
          isSavedToDisk: false,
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
    setStep3Notice(null);
    userPickedCompressionRef.current = false;
    setAttachments((prev) => prev.filter((a) => a.isPrimary || a.id !== id));
  };

  const handleEditAttachment = (
    att: ConfiguredAttachment,
    options?: { startAtStep2?: boolean }
  ) => {
    if (isAnyBlockingWork) return;
    setStep3Error(null);
    setStep3Notice(null);
    setShowAddSourceChoices(false);
    setShowOpenTabList(false);
    setRoutedOpenTabNotice(null);
    setStep1Error(null);
    setStep2Error(null);
    setStep2Notice(null);
    setStep2MismatchWarning(null);
    setStep2SavedReadyToContinue(false);
    setStep2SavedAttachmentDraft(null);
    setDroppedFilePrompt(null);
    setOverwriteTargetPath(null);
    setShowExplorerHelp(false);

    // Primary PDF or open-tab PDF -> edit at Step 1 (if numPages > 1) or Step 2 (if 1 page or startAtStep2)
    let targetDesc: TargetDocDescriptor | null = null;
    if (att.isPrimary) {
      targetDesc = primaryTargetDescriptor;
    } else if (att.kind === 'tab-pdf' && att.tabId) {
      const matchedTab = openTabs.find((t) => t.id === att.tabId);
      if (matchedTab) {
        targetDesc = buildTabDescriptor(matchedTab);
      }
    }

    if (targetDesc) {
      const existingScope: ScopeSelection = att.scope ?? {
        kind: 'all',
        pages: 'all',
        label: `All pages (${targetDesc.numPages})`,
      };
      const existingFolder =
        att.savedDir ??
        dirnameFromPath(att.savedPath) ??
        dirnameFromPath(targetDesc.originalFilePath) ??
        null;

      setEditingAttachmentId(att.id);
      setEditingExternalAttachment(null);
      setConfiguringExtraTab(att.isPrimary ? null : targetDesc);
      setActiveScope(existingScope);
      setCustomRangeInput(
        existingScope.kind === 'custom' && Array.isArray(existingScope.pages)
          ? formatPagesAsRange(existingScope.pages)
          : ''
      );
      setStep2FileName(att.name);
      setStep2Folder(existingFolder);
      setStep2EditMode('rename');
      editInitialRef.current = {
        attachmentId: att.id,
        scope: existingScope,
        fileName: att.name,
        folder: existingFolder,
      };

      if (options?.startAtStep2 || targetDesc.numPages <= 1) {
        setStep1HasPreselection(false);
        setStep(2);
      } else {
        setStep1HasPreselection(true);
        setStep(1);
      }
      return;
    }

    // External PC file -> edit attachment filename in Step 2
    setEditingAttachmentId(att.id);
    setEditingExternalAttachment(att);
    setConfiguringExtraTab(null);
    editInitialRef.current = null;
    setStep2FileName(att.name);
    setStep2Folder(att.savedDir ?? dirnameFromPath(att.savedPath) ?? null);
    setStep(2);
  };

  const handlePickFromOpenTab = (tab: EmailOpenTabOption) => {
    setStep3Notice(null);
    beginExtraTabPipeline(buildTabDescriptor(tab));
  };

  const handlePickFromPc = async () => {
    if (step3Busy) return;
    setStep3Error(null);
    setStep3Notice(null);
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
        const duplicateNames: string[] = [];
        const existingPaths = new Set(
          attachments
            .map((a) => normalizePathForCompare(a.savedPath))
            .filter(Boolean)
        );
        const existingTabIds = new Set(
          attachments.map((a) => a.tabId).filter((id): id is string => Boolean(id))
        );

        for (const file of picked) {
          const norm = normalizePathForCompare(file.path);
          const isPdf = file.name.toLowerCase().endsWith('.pdf');
          const matchingTab = isPdf && norm ? allOpenTabDescriptorsByPath.get(norm) : undefined;

          // Duplicate check BEFORE open-tab routing or direct addition
          const isDupPath = Boolean(norm && existingPaths.has(norm));
          const isDupTab = Boolean(matchingTab && existingTabIds.has(matchingTab.tabId));
          if (isDupPath || isDupTab) {
            duplicateNames.push(file.name);
            continue;
          }

          if (matchingTab) {
            existingTabIds.add(matchingTab.tabId);
            if (norm) existingPaths.add(norm);
            matchedOpenTabs.push(matchingTab);
            continue;
          }

          if (norm) existingPaths.add(norm);

          directAdditions.push({
            id: `ext-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            isPrimary: false,
            isPdf,
            kind: 'other-file',
            name: file.name,
            savedPath: file.path,
            savedDir: dirnameFromPath(file.path) ?? null,
            isSavedToDisk: Boolean(file.path),
            originalSizeBytes: Math.max(0, file.sizeBytes || 0),
          });
        }

        if (duplicateNames.length > 0) {
          const noticeText =
            duplicateNames.length === 1
              ? `"${duplicateNames[0]}" is already in your attachment list.`
              : `${duplicateNames.map((n) => `"${n}"`).join(', ')} are already in your attachment list.`;
          setStep3Notice(noticeText);
        }

        if (directAdditions.length > 0) {
          userPickedCompressionRef.current = false;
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
    setStep3Notice(null);

    const existingKeys = new Set(
      attachments.map((a) => `${a.name.trim().toLowerCase()}::${a.originalSizeBytes}`)
    );
    const additions: ConfiguredAttachment[] = [];
    const duplicateNames: string[] = [];

    for (const f of files) {
      const key = `${f.name.trim().toLowerCase()}::${f.size}`;
      if (existingKeys.has(key)) {
        duplicateNames.push(f.name);
        continue;
      }
      existingKeys.add(key);

      const isPdf = f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf';
      const isImg = !isPdf && isCompressibleImageFileName(f.name);
      let bytes: Uint8Array | null = null;
      if (isPdf || isImg) {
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
        isSavedToDisk: false,
        workingBytes: bytes,
        originalSizeBytes: f.size,
        browserFile: f,
      });
    }

    if (duplicateNames.length > 0) {
      const noticeText =
        duplicateNames.length === 1
          ? `"${duplicateNames[0]}" is already in your attachment list.`
          : `${duplicateNames.map((n) => `"${n}"`).join(', ')} are already in your attachment list.`;
      setStep3Notice(noticeText);
    }

    if (additions.length > 0) {
      userPickedCompressionRef.current = false;
      setAttachments((prev) => [...prev, ...additions]);
      setShowAddSourceChoices(false);
    }
  };

  // =========================================================================
  // STEP-AWARE DRAG & DROP (DESKTOP RAW DROP + NATIVE DRAG + BROWSER FALLBACK)
  // =========================================================================

  const handleDroppedDesktopItemsAsAttachments = useCallback(
    async (items: Array<{ path: string; isDir: boolean; name: string }>) => {
      if (isAnyBlockingWork || isInternalDragOutActive()) return;
      setStep3Error(null);
      setModalDropNotice(null);

      const droppedFolders = items.filter((it) => it && it.isDir);
      const droppedFiles = items.filter((it) => it && !it.isDir && Boolean(it.path));
      const notices: string[] = [];

      if (droppedFolders.length > 0) {
        notices.push("Folders can't be attached — drop individual files instead.");
      }

      const currentList = step3AttachmentsRef.current;
      const stagedList = stagedFilesRef.current;
      const queuedFiles = step1QueuedAttachmentsRef.current;
      const queuedTabs = step1QueuedOpenTabsRef.current;

      const existingPaths = new Set([
        ...currentList.map((a) => normalizePathForCompare(a.savedPath)).filter(Boolean),
        ...stagedList.map((f) => normalizePathForCompare(f.actualPath)).filter(Boolean),
        ...stagedList.map((f) => normalizePathForCompare(f.savedPath)).filter(Boolean),
        ...queuedFiles.map((a) => normalizePathForCompare(a.savedPath)).filter(Boolean),
        ...queuedTabs.map((t) => normalizePathForCompare(t.originalFilePath)).filter(Boolean),
      ]);
      const existingTabIds = new Set([
        ...currentList.map((a) => a.tabId).filter((id): id is string => Boolean(id)),
        ...queuedTabs.map((t) => t.tabId),
      ]);

      const matchedOpenTabs: TargetDocDescriptor[] = [];
      const directAdditions: ConfiguredAttachment[] = [];
      const duplicateNames: string[] = [];

      for (const file of droppedFiles) {
        const norm = normalizePathForCompare(file.path);
        const isPdf = file.name.toLowerCase().endsWith('.pdf');
        const matchingTab = isPdf && norm ? allOpenTabDescriptorsByPath.get(norm) : undefined;

        const isDupPath = Boolean(norm && existingPaths.has(norm));
        const isDupTab = Boolean(matchingTab && existingTabIds.has(matchingTab.tabId));
        if (isDupPath || isDupTab) {
          duplicateNames.push(file.name);
          continue;
        }

        if (matchingTab) {
          existingTabIds.add(matchingTab.tabId);
          if (norm) existingPaths.add(norm);
          matchedOpenTabs.push(matchingTab);
          continue;
        }

        if (norm) existingPaths.add(norm);

        let sizeBytes = 0;
        let cachedBytes: Uint8Array | null = null;
        if (desktop?.readFileFromPath) {
          try {
            const loaded = await desktop.readFileFromPath(file.path);
            if (loaded?.bytes) {
              sizeBytes = loaded.bytes.byteLength;
              if (isPdf || isCompressibleImageFileName(file.name)) {
                cachedBytes = loaded.bytes;
              }
            }
          } catch (err) {
            console.warn(`Could not read dropped file "${file.name}":`, err);
          }
        }

        directAdditions.push({
          id: `ext-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          isPrimary: false,
          isPdf,
          kind: 'other-file',
          name: file.name,
          savedPath: file.path,
          savedDir: dirnameFromPath(file.path) ?? null,
          isSavedToDisk: Boolean(file.path),
          workingBytes: cachedBytes,
          originalSizeBytes: sizeBytes,
        });
      }

      if (duplicateNames.length > 0) {
        notices.push(
          duplicateNames.length === 1
            ? `"${duplicateNames[0]}" is already in your attachment list.`
            : `${duplicateNames.map((n) => `"${n}"`).join(', ')} are already in your attachment list.`
        );
      }

      const combinedNotice = notices.length > 0 ? notices.join(' ') : null;

      // Step 1 Silent Queue: stay on Step 1 and queue dropped files
      if (step === 1 && !showAllSettings) {
        if (directAdditions.length > 0) {
          setStep1QueuedAttachments((prev) => [...prev, ...directAdditions]);
        }
        if (matchedOpenTabs.length > 0) {
          setStep1QueuedOpenTabs((prev) => [...prev, ...matchedOpenTabs]);
        }
        if (combinedNotice) {
          setModalDropNotice(combinedNotice);
        }
        return;
      }

      if (directAdditions.length > 0 || matchedOpenTabs.length > 0) {
        if (matchedOpenTabs.length > 0) {
          userPickedCompressionRef.current = false;
          if (directAdditions.length > 0) {
            setAttachments((prev) => [...prev, ...directAdditions]);
          }
          const [firstTab, ...restTabs] = matchedOpenTabs;
          setPendingTabQueue(restTabs);
          setShowAllSettings(false);
          setStep3Notice(combinedNotice);
          setModalDropNotice(combinedNotice);
          beginExtraTabPipeline(
            firstTab,
            `"${firstTab.originalFileName}" is already open in HezPDF — routed through your open tab so unsaved edits and page selection aren't missed.`
          );
          return;
        }

        // Step 4 incremental drag-and-drop: stay on Step 4 & incrementally compress only newly added file(s)
        if (step === 4 && !showAllSettings) {
          const nextItems = [...step3AttachmentsRef.current, ...directAdditions];
          step3AttachmentsRef.current = nextItems;
          setAttachments(nextItems);
          setModalDropNotice(combinedNotice);
          void ensurePrecompressionRunningRef.current?.(nextItems, { forceLossyTiers: true });
          return;
        }

        // Final Step incremental drag-and-drop: stay on Final Step, run Lossless only & append to stagedFiles
        if (step === 'final' && !showAllSettings) {
          await appendNewAttachmentsOnFinalStepRef.current?.(directAdditions, combinedNotice);
          return;
        }

        userPickedCompressionRef.current = false;
        setAttachments((prev) => [...prev, ...directAdditions]);
        setEditingAttachmentId(null);
        setEditingExternalAttachment(null);
        setConfiguringExtraTab(null);
        setRoutedOpenTabNotice(null);
        editInitialRef.current = null;
        setShowAddSourceChoices(false);
        setShowOpenTabList(false);
        setShowAllSettings(false);
        setStep3Notice(combinedNotice);
        setModalDropNotice(null);
        if (step !== 3 || showAllSettings) {
          setStep(3);
        }
        return;
      }

      // No new files were added — display folder / duplicate notice inline on the current screen
      if (combinedNotice) {
        if (step === 3 && !showAllSettings) {
          setStep3Notice(combinedNotice);
        } else {
          setModalDropNotice(combinedNotice);
        }
      }
    },
    [
      isAnyBlockingWork,
      allOpenTabDescriptorsByPath,
      desktop,
      beginExtraTabPipeline,
      step,
      showAllSettings,
      isInternalDragOutActive,
    ]
  );

  const handleBrowserDroppedFiles = useCallback(
    async (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      browserDragDepthRef.current = 0;
      setIsModalDragHovering(false);

      // Immediately ignore and reject self-dragged attachments from this modal
      if (isInternalDragOutActive(e.dataTransfer)) {
        lastDragOutEndAtRef.current = Date.now();
        isDraggingOutRef.current = false;
        setIsDraggingOut(false);
        return;
      }

      // Only accept genuine external file drops
      if (!e.dataTransfer?.types || !Array.from(e.dataTransfer.types).includes('Files')) {
        return;
      }

      if (isAnyBlockingWork) return;

      // On desktop, native onDesktopRawDrop handles OS file drops with full paths; ignore duplicate HTML5 drop
      if (desktop?.onDesktopRawDrop) return;

      // On Step 2 in browser mode, folders cannot provide disk paths
      if (step === 2 && !showAllSettings) return;

      setStep3Error(null);
      setModalDropNotice(null);

      const dtItems = e.dataTransfer?.items ? Array.from(e.dataTransfer.items) : [];
      let hadFolder = false;
      const files: File[] = [];

      if (dtItems.length > 0) {
        for (const item of dtItems) {
          if (item.kind !== 'file') continue;
          const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => { isDirectory?: boolean } | null }).webkitGetAsEntry?.();
          if (entry?.isDirectory) {
            hadFolder = true;
            continue;
          }
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      } else if (e.dataTransfer?.files) {
        for (const f of Array.from(e.dataTransfer.files)) {
          files.push(f);
        }
      }

      const notices: string[] = [];
      if (hadFolder) {
        notices.push("Folders can't be attached — drop individual files instead.");
      }

      const currentList = step3AttachmentsRef.current;
      const stagedList = stagedFilesRef.current;
      const queuedFiles = step1QueuedAttachmentsRef.current;
      const existingKeys = new Set([
        ...currentList.map((a) => `${a.name.trim().toLowerCase()}::${a.originalSizeBytes}`),
        ...stagedList.map((f) => `${f.name.trim().toLowerCase()}::${f.sizeBytes}`),
        ...queuedFiles.map((a) => `${a.name.trim().toLowerCase()}::${a.originalSizeBytes}`),
      ]);
      const existingPaths = new Set([
        ...currentList.map((a) => normalizePathForCompare(a.savedPath)).filter(Boolean),
        ...stagedList.map((f) => normalizePathForCompare(f.actualPath)).filter(Boolean),
        ...stagedList.map((f) => normalizePathForCompare(f.savedPath)).filter(Boolean),
        ...queuedFiles.map((a) => normalizePathForCompare(a.savedPath)).filter(Boolean),
      ]);
      const additions: ConfiguredAttachment[] = [];
      const duplicateNames: string[] = [];

      for (const f of files) {
        const key = `${f.name.trim().toLowerCase()}::${f.size}`;
        const droppedFilePath = (f as File & { path?: string }).path;
        const normDroppedPath = droppedFilePath ? normalizePathForCompare(droppedFilePath) : '';
        if (existingKeys.has(key) || (normDroppedPath && existingPaths.has(normDroppedPath))) {
          duplicateNames.push(f.name);
          continue;
        }
        existingKeys.add(key);
        if (normDroppedPath) existingPaths.add(normDroppedPath);

        const isPdf = f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf';
        const isImg = !isPdf && isCompressibleImageFileName(f.name);
        let bytes: Uint8Array | null = null;
        if (isPdf || isImg) {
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
          isSavedToDisk: false,
          workingBytes: bytes,
          originalSizeBytes: f.size,
          browserFile: f,
        });
      }

      if (duplicateNames.length > 0) {
        notices.push(
          duplicateNames.length === 1
            ? `"${duplicateNames[0]}" is already in your attachment list.`
            : `${duplicateNames.map((n) => `"${n}"`).join(', ')} are already in your attachment list.`
        );
      }

      const combinedNotice = notices.length > 0 ? notices.join(' ') : null;

      // Step 1 Silent Queue: stay on Step 1 and queue dropped files
      if (step === 1 && !showAllSettings) {
        if (additions.length > 0) {
          setStep1QueuedAttachments((prev) => [...prev, ...additions]);
        }
        if (combinedNotice) {
          setModalDropNotice(combinedNotice);
        }
        return;
      }

      if (additions.length > 0) {
        // Step 4 incremental drag-and-drop: stay on Step 4 & incrementally compress only newly added file(s)
        if (step === 4 && !showAllSettings) {
          const nextItems = [...step3AttachmentsRef.current, ...additions];
          step3AttachmentsRef.current = nextItems;
          setAttachments(nextItems);
          setModalDropNotice(combinedNotice);
          void ensurePrecompressionRunningRef.current?.(nextItems, { forceLossyTiers: true });
          return;
        }

        // Final Step incremental drag-and-drop: stay on Final Step, run Lossless only & append to stagedFiles
        if (step === 'final' && !showAllSettings) {
          await appendNewAttachmentsOnFinalStepRef.current?.(additions, combinedNotice);
          return;
        }

        userPickedCompressionRef.current = false;
        setAttachments((prev) => [...prev, ...additions]);
        setEditingAttachmentId(null);
        setEditingExternalAttachment(null);
        setConfiguringExtraTab(null);
        setRoutedOpenTabNotice(null);
        editInitialRef.current = null;
        setShowAddSourceChoices(false);
        setShowOpenTabList(false);
        setShowAllSettings(false);
        setStep3Notice(combinedNotice);
        setModalDropNotice(null);
        if (step !== 3 || showAllSettings) {
          setStep(3);
        }
        return;
      }

      if (combinedNotice) {
        if (step === 3 && !showAllSettings) {
          setStep3Notice(combinedNotice);
        } else {
          setModalDropNotice(combinedNotice);
        }
      }
    },
    [isAnyBlockingWork, desktop, step, showAllSettings, isInternalDragOutActive]
  );

  // Subscribe to desktop.onNativeFileDrag while modal is visible for step-aware highlight banner
  useEffect(() => {
    if (!isVisible) {
      browserDragDepthRef.current = 0;
      setIsModalDragHovering(false);
      return;
    }
    if (!desktop?.onNativeFileDrag) return;
    const unsubscribe = desktop.onNativeFileDrag((evt) => {
      // Ignore native hover events caused by dragging attachments OUT of this modal
      if (isInternalDragOutActive()) {
        setIsModalDragHovering(false);
        return;
      }
      if (evt.type === 'leave') {
        setIsModalDragHovering(false);
      } else if (evt.type === 'enter' || evt.type === 'over') {
        setIsModalDragHovering(true);
      }
    });
    return () => {
      unsubscribe?.();
      setIsModalDragHovering(false);
    };
  }, [isVisible, desktop, isInternalDragOutActive]);

  // Keep desktop.onDesktopRawDrop subscribed across ALL steps while visible (always returns true so nothing leaks to App.tsx)
  useEffect(() => {
    if (!isVisible || !desktop?.onDesktopRawDrop) return;
    const unsubscribe = desktop.onDesktopRawDrop((items) => {
      browserDragDepthRef.current = 0;
      setIsModalDragHovering(false);

      // Immediately ignore and reject self-dragged attachments dropped back onto this modal
      if (isInternalDragOutActive()) {
        return true;
      }

      if (!items || items.length === 0) return true;

      // Step 2: folder-drop & "You imported a file, not a folder" prompt
      if (step === 2 && !showAllSettings) {
        if (editingExternalAttachment) return true;
        const first = items[0];
        if (!first || !first.path) return true;

        setStep2Error(null);
        setStep2Notice(null);
        setModalDropNotice(null);

        if (first.isDir) {
          setStep2Folder(first.path);
          setDroppedFilePrompt(null);
          setOverwriteTargetPath(null);
          setStep2SavedReadyToContinue(false);
          return true;
        }

        const droppedNorm = normalizePathForCompare(first.path);
        const currentNorm = normalizePathForCompare(activeTarget.originalFilePath);
        if (currentNorm && droppedNorm === currentNorm) {
          setDroppedFilePrompt(null);
          setStep2Notice(`"${first.name}" is already the current file.`);
          return true;
        }

        const parentDir = dirnameFromPath(first.path) || '';
        setDroppedFilePrompt({
          filePath: first.path,
          fileName: first.name,
          parentDir,
        });
        return true;
      }

      // All other steps (Step 1, Step 3, Step 4, Final Step, All Settings): add dropped files as attachments
      void handleDroppedDesktopItemsAsAttachments(items);
      return true;
    });

    return () => {
      unsubscribe?.();
    };
  }, [
    isVisible,
    step,
    showAllSettings,
    desktop,
    activeTarget.originalFilePath,
    editingExternalAttachment,
    handleDroppedDesktopItemsAsAttachments,
    isInternalDragOutActive,
  ]);

  // =========================================================================
  // COMPRESSION ENGINE HELPERS (LOSSLESS, BASIC, STRONG, STRONG GRAYSCALE)
  // =========================================================================

  const runCompressionForAllAttachments = useCallback(
    async (
      items: ConfiguredAttachment[],
      level: PdfCompressionLevel,
      grayscale: boolean,
      signal: AbortSignal
    ): Promise<{
      pdfResults: Record<string, PdfCompressionResult>;
      imageResults: Record<string, CompressStandaloneImageResult>;
    }> => {
      const pdfResults: Record<string, PdfCompressionResult> = {};
      const imageResults: Record<string, CompressStandaloneImageResult> = {};
      const pdfItems = items.filter((a) => a.isPdf);
      const cache = precompCacheRef.current;

      for (const item of pdfItems) {
        if (signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        const sig = getAttachmentContentSig(item);
        const cached = cache.get(sig);
        const hit =
          level === 'lossless'
            ? cached?.losslessPdf
            : level === 'basic'
            ? cached?.basicPdf
            : grayscale
            ? cached?.strongGrayPdf
            : cached?.strongColorPdf;
        if (hit) {
          pdfResults[item.id] = hit;
          continue;
        }

        const itemAnnotations = item.annotations ?? [];
        const isWholeTabDoc =
          (item.kind === 'primary-pdf' || item.kind === 'tab-pdf') &&
          Boolean(item.tabId || item.isPrimary) &&
          (!item.scope || item.scope.kind === 'all' || item.scope.pages === 'all');
        const docKey = isWholeTabDoc ? item.tabId ?? (item.isPrimary ? activeTabId : null) : null;
        const canUseNativeDocCompression = Boolean(
          docKey && itemAnnotations.length === 0 && desktop?.compressPdfDocNative
        );

        let srcBytes = item.workingBytes ?? item.savedBytes ?? null;
        if (docKey && !canUseNativeDocCompression && onEnsureTabBytesSynced) {
          const synced = await onEnsureTabBytesSynced(docKey);
          if (synced && synced.byteLength > 0) {
            srcBytes = synced;
          }
        }
        if (!srcBytes && !canUseNativeDocCompression && item.savedPath && desktop?.readFileFromPath) {
          const loaded = await desktop.readFileFromPath(item.savedPath);
          if (loaded?.bytes) {
            srcBytes = loaded.bytes;
          }
        }
        if (!srcBytes && !canUseNativeDocCompression && item.browserFile) {
          srcBytes = new Uint8Array(await item.browserFile.arrayBuffer());
        }
        if (!srcBytes && !canUseNativeDocCompression) continue;

        const res = await compressPdfDocument({
          pdfBytes: srcBytes ?? new Uint8Array(0),
          docKey,
          resolveFallbackBytes:
            canUseNativeDocCompression && docKey && onEnsureTabBytesSynced
              ? () => onEnsureTabBytesSynced(docKey)
              : undefined,
          level,
          annotations: itemAnnotations,
          defaultMeasureSettings: item.defaultMeasureSettings ?? defaultMeasureSettings,
          grayscale: level === 'strong' ? grayscale : false,
          removeAttachments: true,
          signal,
        });
        pdfResults[item.id] = res;

        const entry = cache.get(sig) ?? {};
        if (level === 'lossless') entry.losslessPdf = res;
        else if (level === 'basic') entry.basicPdf = res;
        else if (grayscale) entry.strongGrayPdf = res;
        else entry.strongColorPdf = res;
        cache.set(sig, entry);
      }

      // Standalone compressible pictures (JPG, PNG, WebP, BMP) during Basic / Strong runs
      if (level === 'basic' || level === 'strong') {
        const imageItems = items.filter((a) => !a.isPdf && isCompressibleImageFileName(a.name));
        for (const item of imageItems) {
          if (signal.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }
          const sig = getAttachmentContentSig(item);
          const cached = cache.get(sig);
          const hit =
            level === 'basic'
              ? cached?.basicImg
              : grayscale
              ? cached?.strongGrayImg
              : cached?.strongColorImg;
          if (hit) {
            imageResults[item.id] = hit.wasCompressed
              ? { ...hit, outputFileName: toCompressedImageFileName(item.name) }
              : { ...hit, outputFileName: item.name };
            continue;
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

          const imgRes = await compressStandaloneImage({
            bytes: srcBytes,
            fileName: item.name,
            level,
            grayscale: level === 'strong' ? grayscale : false,
            signal,
          });
          imageResults[item.id] = imgRes;

          const entry = cache.get(sig) ?? {};
          if (level === 'basic') entry.basicImg = imgRes;
          else if (grayscale) entry.strongGrayImg = imgRes;
          else entry.strongColorImg = imgRes;
          cache.set(sig, entry);
        }
      }

      return { pdfResults, imageResults };
    },
    [desktop, activeTabId, defaultMeasureSettings, onEnsureTabBytesSynced]
  );

  const computeTotalBytesWithResults = useCallback(
    (
      items: ConfiguredAttachment[],
      resultsById?: Record<string, PdfCompressionResult>,
      imageResultsById?: Record<string, CompressStandaloneImageResult>
    ): number => {
      return items.reduce((sum, item) => {
        if (item.isPdf && resultsById?.[item.id]) {
          return sum + resultsById[item.id].compressedSize;
        }
        if (!item.isPdf && imageResultsById?.[item.id]) {
          return sum + imageResultsById[item.id].compressedSize;
        }
        return sum + item.originalSizeBytes;
      }, 0);
    },
    []
  );

  const computeCompressibleBytesWithResults = useCallback(
    (
      items: ConfiguredAttachment[],
      resultsById?: Record<string, PdfCompressionResult>,
      imageResultsById?: Record<string, CompressStandaloneImageResult>
    ): number => {
      return items.reduce((sum, item) => {
        if (item.isPdf) {
          return sum + (resultsById?.[item.id]?.compressedSize ?? item.originalSizeBytes);
        }
        if (isCompressibleImageFileName(item.name)) {
          return sum + (imageResultsById?.[item.id]?.compressedSize ?? item.originalSizeBytes);
        }
        return sum;
      }, 0);
    },
    []
  );

  const isAttachmentDirty = useCallback(
    (item: ConfiguredAttachment): boolean => {
      if (item.isPrimary) return primaryDocDirty || primaryDocUntitled;
      if (item.tabId) {
        const matched = openTabs.find((t) => t.id === item.tabId);
        if (matched) return matched.isDirty;
      }
      return false;
    },
    [primaryDocDirty, primaryDocUntitled, openTabs]
  );

  // Stage files into temp (never exposing temp path in UI) & navigate to Final Step
  const stageAndEnterFinalStep = useCallback(
    async (params: {
      items: ConfiguredAttachment[];
      choice: CompressionChoice;
      resultsById?: Record<string, PdfCompressionResult>;
      imageResultsById?: Record<string, CompressStandaloneImageResult>;
      entrySource: FinalStepEntrySource;
      autoCopyToClipboard: boolean;
    }) => {
      const {
        items,
        choice,
        resultsById,
        imageResultsById,
        entrySource,
        autoCopyToClipboard,
      } = params;
      setFinalError(null);
      setCopiedToClipboard(false);

      const isLossy = choice === 'basic' || choice === 'strong';

      const isRenamedFromDiskPath = (item: ConfiguredAttachment): boolean => {
        if (!item.savedPath) return false;
        const base = item.savedPath.split(/[\\/]/).pop() || '';
        return Boolean(base && item.name.trim().toLowerCase() !== base.trim().toLowerCase());
      };

      const canUseDirectCloudPath = (
        item: ConfiguredAttachment,
        compRes?: PdfCompressionResult
      ): boolean => {
        if (choice !== 'cloud') return false;
        if (!item.savedPath) return false;
        if (isRenamedFromDiskPath(item)) return false;
        if (isAttachmentDirty(item)) return false;
        if ((item.annotations?.length ?? 0) > 0) return false;
        if (item.isPdf && compRes && compRes.hezProjectBytesRemoved !== 0) return false;
        return true;
      };

      const needsTemp = items.some((item) => {
        const compRes = item.isPdf ? resultsById?.[item.id] : undefined;
        if (canUseDirectCloudPath(item, compRes)) return false;
        if (item.isPdf && compRes) return true;
        if (!item.isPdf && imageResultsById?.[item.id]?.wasCompressed) return true;
        if (!item.savedPath) return true;
        if (isRenamedFromDiskPath(item)) return true;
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
        const imgCompRes = !item.isPdf ? imageResultsById?.[item.id] : undefined;
        const hasDiskSave = Boolean(item.isSavedToDisk ?? item.savedPath);
        const effectiveSavedPath = hasDiskSave ? item.savedPath : null;
        const effectiveSavedDir = hasDiskSave
          ? item.savedDir || dirnameFromPath(item.savedPath) || null
          : null;

        // Instant Cloud Upload bypass: reuse existing clean disk file directly without copying 100+ MB to %TEMP%
        if (canUseDirectCloudPath(item, compRes) && item.savedPath) {
          makeUniqueName(item.name);
          const displayPath = hasDiskSave
            ? formatTrimmedDisplayFilePath(effectiveSavedPath, effectiveSavedDir, item.name)
            : item.name;
          staged.push({
            id: item.id,
            name: item.name,
            displayPath,
            savedPath: effectiveSavedPath,
            savedDir: effectiveSavedDir,
            isSavedToDisk: hasDiskSave,
            sizeBytes: item.originalSizeBytes || compRes?.originalSize || 0,
            actualPath: item.savedPath,
            isPdf: item.isPdf,
            isLossyCompressed: false,
            bytes: item.savedBytes ?? item.workingBytes ?? null,
            browserFile: item.browserFile,
          });
          continue;
        }

        if (compRes) {
          const outName = makeUniqueName(item.name);
          const displayPath = hasDiskSave
            ? formatTrimmedDisplayFilePath(effectiveSavedPath, effectiveSavedDir, item.name)
            : item.name;
          let tempPath: string | null = null;
          if (desktop?.writeTempEmailFile) {
            tempPath = await desktop.writeTempEmailFile(outName, compRes.compressedBytes);
          }
          staged.push({
            id: item.id,
            name: item.name,
            displayPath,
            savedPath: effectiveSavedPath,
            savedDir: effectiveSavedDir,
            isSavedToDisk: hasDiskSave,
            sizeBytes: compRes.compressedSize,
            actualPath: tempPath || item.savedPath,
            isPdf: true,
            isLossyCompressed: isLossy,
            bytes: compRes.compressedBytes,
          });
        } else if (imgCompRes && imgCompRes.wasCompressed) {
          // Stage compressed standalone pictures ONLY in %TEMP%\HezPDF-Email\ (never touch original on disk)
          const effectiveOutputName = toCompressedImageFileName(item.name);
          const outImgName = makeUniqueName(effectiveOutputName);
          const displayPath = hasDiskSave
            ? formatTrimmedDisplayFilePath(
                effectiveSavedPath,
                effectiveSavedDir,
                effectiveOutputName
              )
            : effectiveOutputName;
          let tempPath: string | null = null;
          if (desktop?.writeTempEmailFile) {
            tempPath = await desktop.writeTempEmailFile(outImgName, imgCompRes.compressedBytes);
          }
          staged.push({
            id: item.id,
            name: effectiveOutputName,
            displayPath,
            savedPath: effectiveSavedPath,
            savedDir: effectiveSavedDir,
            isSavedToDisk: hasDiskSave,
            sizeBytes: imgCompRes.compressedSize,
            actualPath: tempPath || item.savedPath,
            isPdf: false,
            isLossyCompressed: isLossy,
            bytes: imgCompRes.compressedBytes,
          });
        } else if (item.savedPath) {
          const outName = makeUniqueName(item.name);
          const displayPath = hasDiskSave
            ? formatTrimmedDisplayFilePath(effectiveSavedPath, effectiveSavedDir, item.name)
            : item.name;
          let actualPath = item.savedPath;
          let stagedBytes = item.savedBytes ?? item.workingBytes ?? null;
          if (isRenamedFromDiskPath(item) && desktop?.writeTempEmailFile) {
            if (!stagedBytes && desktop?.readFileFromPath) {
              try {
                const loaded = await desktop.readFileFromPath(item.savedPath);
                if (loaded?.bytes) stagedBytes = loaded.bytes;
              } catch {
                // Keep original path fallback if unreadable
              }
            }
            if (stagedBytes) {
              actualPath = await desktop.writeTempEmailFile(outName, stagedBytes);
            }
          }
          staged.push({
            id: item.id,
            name: item.name,
            displayPath,
            savedPath: effectiveSavedPath,
            savedDir: effectiveSavedDir,
            isSavedToDisk: hasDiskSave,
            sizeBytes: stagedBytes ? stagedBytes.byteLength : item.originalSizeBytes,
            actualPath,
            isPdf: item.isPdf,
            isLossyCompressed: false,
            bytes: stagedBytes,
            browserFile: item.browserFile,
          });
        } else {
          const outName = makeUniqueName(item.name);
          const displayPath = hasDiskSave
            ? formatTrimmedDisplayFilePath(effectiveSavedPath, effectiveSavedDir, item.name)
            : item.name;
          let rawBytes = item.savedBytes ?? item.workingBytes ?? null;
          if (!rawBytes && item.tabId && onEnsureTabBytesSynced) {
            rawBytes = await onEnsureTabBytesSynced(item.tabId);
          }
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
            savedPath: effectiveSavedPath,
            savedDir: effectiveSavedDir,
            isSavedToDisk: hasDiskSave,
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
      setModalDropNotice(null);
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
    [desktop, isAttachmentDirty]
  );

  // Hydrate any already-completed per-attachment compression results from precompCacheRef
  const hydrateVariantFromCache = useCallback(
    (
      items: ConfiguredAttachment[],
      level: PdfCompressionLevel,
      grayscale: boolean
    ): {
      pdfResults: Record<string, PdfCompressionResult>;
      imageResults: Record<string, CompressStandaloneImageResult>;
      missingCount: number;
    } => {
      const cache = precompCacheRef.current;
      const pdfResults: Record<string, PdfCompressionResult> = {};
      const imageResults: Record<string, CompressStandaloneImageResult> = {};
      let missingCount = 0;

      for (const item of items) {
        const sig = getAttachmentContentSig(item);
        const cached = cache.get(sig);
        if (item.isPdf) {
          const hit =
            level === 'lossless'
              ? cached?.losslessPdf
              : level === 'basic'
              ? cached?.basicPdf
              : grayscale
              ? cached?.strongGrayPdf
              : cached?.strongColorPdf;
          if (hit) {
            pdfResults[item.id] = hit;
          } else {
            missingCount++;
          }
        } else if (
          (level === 'basic' || level === 'strong') &&
          isCompressibleImageFileName(item.name)
        ) {
          const hit =
            level === 'basic'
              ? cached?.basicImg
              : grayscale
              ? cached?.strongGrayImg
              : cached?.strongColorImg;
          if (hit) {
            imageResults[item.id] = hit.wasCompressed
              ? { ...hit, outputFileName: toCompressedImageFileName(item.name) }
              : { ...hit, outputFileName: item.name };
          } else {
            missingCount++;
          }
        }
      }

      return { pdfResults, imageResults, missingCount };
    },
    []
  );

  // Incremental background runner for Basic / Strong (color) / Strong (grayscale):
  // Preserves all cached results immediately and compresses ONLY missing items, prioritizing priorityTier if provided.
  const startBackgroundBasicAndStrong = useCallback(
    (
      items: ConfiguredAttachment[],
      priorityTier?: 'basic' | 'strong-color' | 'strong-gray'
    ) => {
      bgCompressionAbortRef.current?.abort();
      strongGrayAbortRef.current?.abort();
      const controller = new AbortController();
      bgCompressionAbortRef.current = controller;

      const basicHydrated = hydrateVariantFromCache(items, 'basic', false);
      const strongColorHydrated = hydrateVariantFromCache(items, 'strong', false);
      const strongGrayHydrated = hydrateVariantFromCache(items, 'strong', true);

      setBasicState({
        status: basicHydrated.missingCount === 0 ? 'done' : 'running',
        resultsByAttachmentId: basicHydrated.pdfResults,
        imageResultsByAttachmentId: basicHydrated.imageResults,
      });
      setStrongColorState({
        status: strongColorHydrated.missingCount === 0 ? 'done' : 'running',
        resultsByAttachmentId: strongColorHydrated.pdfResults,
        imageResultsByAttachmentId: strongColorHydrated.imageResults,
      });
      setStrongGrayState({
        status: strongGrayHydrated.missingCount === 0 ? 'done' : 'running',
        resultsByAttachmentId: strongGrayHydrated.pdfResults,
        imageResultsByAttachmentId: strongGrayHydrated.imageResults,
      });

      if (
        basicHydrated.missingCount === 0 &&
        strongColorHydrated.missingCount === 0 &&
        strongGrayHydrated.missingCount === 0
      ) {
        return;
      }

      const defaultOrder: Array<'basic' | 'strong-color' | 'strong-gray'> = [
        'basic',
        'strong-color',
        'strong-gray',
      ];
      const runOrder = priorityTier
        ? [priorityTier, ...defaultOrder.filter((t) => t !== priorityTier)]
        : defaultOrder;

      void (async () => {
        try {
          for (const tier of runOrder) {
            if (controller.signal.aborted) return;
            if (tier === 'basic' && basicHydrated.missingCount > 0) {
              const basicRun = await runCompressionForAllAttachments(
                items,
                'basic',
                false,
                controller.signal
              );
              if (controller.signal.aborted) return;
              setBasicState({
                status: 'done',
                resultsByAttachmentId: basicRun.pdfResults,
                imageResultsByAttachmentId: basicRun.imageResults,
              });
            } else if (tier === 'strong-color' && strongColorHydrated.missingCount > 0) {
              const strongRun = await runCompressionForAllAttachments(
                items,
                'strong',
                false,
                controller.signal
              );
              if (controller.signal.aborted) return;
              setStrongColorState({
                status: 'done',
                resultsByAttachmentId: strongRun.pdfResults,
                imageResultsByAttachmentId: strongRun.imageResults,
              });
            } else if (tier === 'strong-gray' && strongGrayHydrated.missingCount > 0) {
              const strongGrayRun = await runCompressionForAllAttachments(
                items,
                'strong',
                true,
                controller.signal
              );
              if (controller.signal.aborted) return;
              setStrongGrayState({
                status: 'done',
                resultsByAttachmentId: strongGrayRun.pdfResults,
                imageResultsByAttachmentId: strongGrayRun.imageResults,
              });
            }
          }
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') return;
          const msg = err instanceof Error ? err.message : 'Compression failed.';
          setBasicState((prev) =>
            prev.status === 'running'
              ? { ...prev, status: 'error', error: msg }
              : prev
          );
          setStrongColorState((prev) =>
            prev.status === 'running'
              ? { ...prev, status: 'error', error: msg }
              : prev
          );
          setStrongGrayState((prev) =>
            prev.status === 'running'
              ? { ...prev, status: 'error', error: msg }
              : prev
          );
        }
      })();
    },
    [hydrateVariantFromCache, runCompressionForAllAttachments]
  );

  // Trigger Strong Grayscale when user selects Strong -> "No" (don't keep color)
  const triggerStrongGrayscale = useCallback(
    (items: ConfiguredAttachment[]) => {
      const hydrated = hydrateVariantFromCache(items, 'strong', true);
      if (hydrated.missingCount === 0) {
        setStrongGrayState({
          status: 'done',
          resultsByAttachmentId: hydrated.pdfResults,
          imageResultsByAttachmentId: hydrated.imageResults,
        });
        return;
      }

      strongGrayAbortRef.current?.abort();
      const controller = new AbortController();
      strongGrayAbortRef.current = controller;
      setStrongGrayState({
        status: 'running',
        resultsByAttachmentId: hydrated.pdfResults,
        imageResultsByAttachmentId: hydrated.imageResults,
      });

      void (async () => {
        try {
          const res = await runCompressionForAllAttachments(items, 'strong', true, controller.signal);
          if (controller.signal.aborted) return;
          setStrongGrayState({
            status: 'done',
            resultsByAttachmentId: res.pdfResults,
            imageResultsByAttachmentId: res.imageResults,
          });
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') return;
          setStrongGrayState((prev) => ({
            ...prev,
            status: 'error',
            error: err instanceof Error ? err.message : 'Grayscale compression failed.',
          }));
        }
      })();
    },
    [hydrateVariantFromCache, runCompressionForAllAttachments]
  );

  // Rename-safe & incremental background pre-compression orchestrator:
  // Preserves all already-compressed per-file results from precompCacheRef and compresses ONLY missing files.
  const ensurePrecompressionRunning = useCallback(
    (
      items: ConfiguredAttachment[],
      options?: {
        priorityTier?: 'basic' | 'strong-color' | 'strong-gray';
        forceLossyTiers?: boolean;
      }
    ) => {
      const listSig = items.map(getAttachmentContentSig).join('|');
      const losslessHydrated = hydrateVariantFromCache(items, 'lossless', false);
      const basicHydrated = hydrateVariantFromCache(items, 'basic', false);
      const strongColorHydrated = hydrateVariantFromCache(items, 'strong', false);
      const strongGrayHydrated = hydrateVariantFromCache(items, 'strong', true);

      const allLossyMissing =
        basicHydrated.missingCount > 0 ||
        strongColorHydrated.missingCount > 0 ||
        strongGrayHydrated.missingCount > 0;

      if (
        !options?.forceLossyTiers &&
        !options?.priorityTier &&
        lastPrecompListSigRef.current === listSig &&
        inFlightLosslessPromiseRef.current &&
        (losslessStateRef.current.status === 'running' || losslessStateRef.current.status === 'done')
      ) {
        return inFlightLosslessPromiseRef.current;
      }

      lastPrecompListSigRef.current = listSig;
      losslessAbortRef.current?.abort();
      bgCompressionAbortRef.current?.abort();
      strongGrayAbortRef.current?.abort();

      const beforeTotal = computeTotalBytesWithResults(items);
      setLosslessSummaryBeforeBytes(beforeTotal);
      setStep4Error(null);

      // Hydrate all tiers immediately from cache so existing results stay visible with zero wipe/flicker
      setBasicState({
        status:
          basicHydrated.missingCount === 0 && Object.keys(basicHydrated.pdfResults).length + Object.keys(basicHydrated.imageResults).length > 0
            ? 'done'
            : 'idle',
        resultsByAttachmentId: basicHydrated.pdfResults,
        imageResultsByAttachmentId: basicHydrated.imageResults,
      });
      setStrongColorState({
        status:
          strongColorHydrated.missingCount === 0 && Object.keys(strongColorHydrated.pdfResults).length + Object.keys(strongColorHydrated.imageResults).length > 0
            ? 'done'
            : 'idle',
        resultsByAttachmentId: strongColorHydrated.pdfResults,
        imageResultsByAttachmentId: strongColorHydrated.imageResults,
      });
      setStrongGrayState({
        status:
          strongGrayHydrated.missingCount === 0 && Object.keys(strongGrayHydrated.pdfResults).length + Object.keys(strongGrayHydrated.imageResults).length > 0
            ? 'done'
            : 'idle',
        resultsByAttachmentId: strongGrayHydrated.pdfResults,
        imageResultsByAttachmentId: strongGrayHydrated.imageResults,
      });

      // Fast incremental path: Lossless already cached for every item!
      if (losslessHydrated.missingCount === 0) {
        const afterTotal = computeTotalBytesWithResults(
          items,
          losslessHydrated.pdfResults,
          losslessHydrated.imageResults
        );
        setLosslessSummaryAfterBytes(afterTotal);
        setLosslessState({
          status: 'done',
          resultsByAttachmentId: losslessHydrated.pdfResults,
          imageResultsByAttachmentId: losslessHydrated.imageResults,
        });

        if (afterTotal >= OVER_LIMIT_BYTES || (options?.forceLossyTiers && allLossyMissing)) {
          startBackgroundBasicAndStrong(items, options?.priorityTier);
        }

        const resolved = Promise.resolve({
          listSig,
          pdfResults: losslessHydrated.pdfResults,
          imageResults: losslessHydrated.imageResults,
          beforeTotal,
          afterTotal,
        });
        inFlightLosslessPromiseRef.current = resolved;
        return resolved;
      }

      const controller = new AbortController();
      losslessAbortRef.current = controller;

      setLosslessState({
        status: 'running',
        resultsByAttachmentId: losslessHydrated.pdfResults,
        imageResultsByAttachmentId: losslessHydrated.imageResults,
      });

      const promise = (async () => {
        try {
          const losslessRun = await runCompressionForAllAttachments(
            items,
            'lossless',
            false,
            controller.signal
          );
          if (controller.signal.aborted) return null;

          const afterTotal = computeTotalBytesWithResults(
            items,
            losslessRun.pdfResults,
            losslessRun.imageResults
          );
          setLosslessSummaryAfterBytes(afterTotal);
          setLosslessState({
            status: 'done',
            resultsByAttachmentId: losslessRun.pdfResults,
            imageResultsByAttachmentId: losslessRun.imageResults,
          });

          if (afterTotal >= OVER_LIMIT_BYTES || options?.forceLossyTiers) {
            startBackgroundBasicAndStrong(items, options?.priorityTier);
          }

          return {
            listSig,
            pdfResults: losslessRun.pdfResults,
            imageResults: losslessRun.imageResults,
            beforeTotal,
            afterTotal,
          };
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') return null;
          const msg = err instanceof Error ? err.message : 'Could not prepare PDF attachments.';
          setLosslessState((prev) => ({
            ...prev,
            status: 'error',
            error: msg,
          }));
          throw err;
        }
      })();

      void promise.catch(() => {});
      inFlightLosslessPromiseRef.current = promise;
      return promise;
    },
    [
      computeTotalBytesWithResults,
      hydrateVariantFromCache,
      runCompressionForAllAttachments,
      startBackgroundBasicAndStrong,
    ]
  );

  // Incremental Final Step drag-and-drop: stay on Final Step, run ONLY Lossless on new files,
  // stage them to temp without clearing existing staged files, append to stagedFiles, and reset clipboard state.
  const appendNewAttachmentsOnFinalStep = useCallback(
    async (newItems: ConfiguredAttachment[], notice?: string | null) => {
      if (newItems.length === 0) return;
      setIsStagingFinalAdditions(true);
      setFinalError(null);
      setModalDropNotice(notice ?? null);

      const nextAllItems = [...step3AttachmentsRef.current, ...newItems];
      step3AttachmentsRef.current = nextAllItems;
      setAttachments(nextAllItems);

      try {
        const ctrl = new AbortController();
        const losslessRun = await runCompressionForAllAttachments(newItems, 'lossless', false, ctrl.signal);

        // Merge new lossless results into losslessState & update summaries (preserving existing results)
        const mergedPdfResults = {
          ...losslessStateRef.current.resultsByAttachmentId,
          ...losslessRun.pdfResults,
        };
        const mergedImgResults = {
          ...losslessStateRef.current.imageResultsByAttachmentId,
          ...losslessRun.imageResults,
        };
        lastPrecompListSigRef.current = nextAllItems.map(getAttachmentContentSig).join('|');
        setLosslessState({
          status: 'done',
          resultsByAttachmentId: mergedPdfResults,
          imageResultsByAttachmentId: mergedImgResults,
        });
        setLosslessSummaryBeforeBytes(computeTotalBytesWithResults(nextAllItems));
        setLosslessSummaryAfterBytes(
          computeTotalBytesWithResults(nextAllItems, mergedPdfResults, mergedImgResults)
        );

        // Stage ONLY the newly added files to temp without clearing existing staged files
        const usedNames = new Set(stagedFilesRef.current.map((f) => f.name.toLowerCase()));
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

        const newlyStaged: StagedEmailFile[] = [];
        for (const item of newItems) {
          const compRes = item.isPdf ? losslessRun.pdfResults[item.id] : undefined;
          const hasDiskSave = Boolean(item.isSavedToDisk ?? item.savedPath);
          const effectiveSavedPath = hasDiskSave ? item.savedPath : null;
          const effectiveSavedDir = hasDiskSave
            ? item.savedDir || dirnameFromPath(item.savedPath) || null
            : null;
          const outName = makeUniqueName(item.name);
          const displayPath = hasDiskSave
            ? formatTrimmedDisplayFilePath(effectiveSavedPath, effectiveSavedDir, item.name)
            : item.name;

          if (compRes) {
            let tempPath: string | null = null;
            if (desktop?.writeTempEmailFile) {
              tempPath = await desktop.writeTempEmailFile(outName, compRes.compressedBytes);
            }
            newlyStaged.push({
              id: item.id,
              name: item.name,
              displayPath,
              savedPath: effectiveSavedPath,
              savedDir: effectiveSavedDir,
              isSavedToDisk: hasDiskSave,
              sizeBytes: compRes.compressedSize,
              actualPath: tempPath || item.savedPath,
              isPdf: true,
              isLossyCompressed: false,
              bytes: compRes.compressedBytes,
            });
          } else if (item.savedPath) {
            const stagedBytes = item.savedBytes ?? item.workingBytes ?? null;
            newlyStaged.push({
              id: item.id,
              name: item.name,
              displayPath,
              savedPath: effectiveSavedPath,
              savedDir: effectiveSavedDir,
              isSavedToDisk: hasDiskSave,
              sizeBytes: stagedBytes ? stagedBytes.byteLength : item.originalSizeBytes,
              actualPath: item.savedPath,
              isPdf: item.isPdf,
              isLossyCompressed: false,
              bytes: stagedBytes,
              browserFile: item.browserFile,
            });
          } else {
            let rawBytes = item.savedBytes ?? item.workingBytes ?? null;
            if (!rawBytes && item.tabId && onEnsureTabBytesSynced) {
              rawBytes = await onEnsureTabBytesSynced(item.tabId);
            }
            if (!rawBytes && item.browserFile) {
              rawBytes = new Uint8Array(await item.browserFile.arrayBuffer());
            }
            let tempPath: string | null = null;
            if (rawBytes && desktop?.writeTempEmailFile) {
              tempPath = await desktop.writeTempEmailFile(outName, rawBytes);
            }
            newlyStaged.push({
              id: item.id,
              name: item.name,
              displayPath,
              savedPath: effectiveSavedPath,
              savedDir: effectiveSavedDir,
              isSavedToDisk: hasDiskSave,
              sizeBytes: rawBytes ? rawBytes.byteLength : item.originalSizeBytes,
              actualPath: tempPath,
              isPdf: item.isPdf,
              isLossyCompressed: false,
              bytes: rawBytes,
              browserFile: item.browserFile,
            });
          }
        }

        setStagedFiles((prev) => [...prev, ...newlyStaged]);
        setCopiedToClipboard(false);
        setFinalStepEntrySource('normal');
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        setFinalError(err instanceof Error ? err.message : 'Could not add dropped file(s).');
      } finally {
        setIsStagingFinalAdditions(false);
      }
    },
    [computeTotalBytesWithResults, desktop, runCompressionForAllAttachments]
  );

  const ensurePrecompressionRunningRef = useRef(ensurePrecompressionRunning);
  ensurePrecompressionRunningRef.current = ensurePrecompressionRunning;
  const appendNewAttachmentsOnFinalStepRef = useRef(appendNewAttachmentsOnFinalStep);
  appendNewAttachmentsOnFinalStepRef.current = appendNewAttachmentsOnFinalStep;

  // Trigger early background pre-compression:
  // - 1-page primary PDF: immediately on open
  // - Multi-page primary PDF: as soon as user picks scope in Step 1 (and whenever attachments change in Step 3)
  // - Rename-safe: depends ONLY on content signatures (excludes filename/folder/save-path)
  const attachmentsContentSig = useMemo(
    () => attachments.map(getAttachmentContentSig).join('|'),
    [attachments]
  );

  useEffect(() => {
    if (!isVisible) return;
    if (!hasChosenPrimaryScopeRef.current && step === 1) return;
    if (step === 'final') return;
    void ensurePrecompressionRunning(step3AttachmentsRef.current);
  }, [isVisible, attachmentsContentSig, step, ensurePrecompressionRunning]);

  // Finish Step 3 -> reuse early pre-compressed Lossless (or await in-flight) + progressive Step 4 / Final Step routing
  const handleFinishStep3 = async () => {
    if (step3Busy) return;
    setStep3Busy(true);
    setStep3Error(null);
    setStep4Error(null);
    setModalDropNotice(null);

    const currentItems = step3AttachmentsRef.current;
    const currentListSig = currentItems.map(getAttachmentContentSig).join('|');

    // Fast path: Lossless already completed in the background!
    if (
      lastPrecompListSigRef.current === currentListSig &&
      losslessStateRef.current.status === 'done'
    ) {
      try {
        const losslessPdfResults = losslessStateRef.current.resultsByAttachmentId;
        const losslessImageResults = losslessStateRef.current.imageResultsByAttachmentId;
        const afterTotal = computeTotalBytesWithResults(
          currentItems,
          losslessPdfResults,
          losslessImageResults
        );
        setLosslessSummaryBeforeBytes(computeTotalBytesWithResults(currentItems));
        setLosslessSummaryAfterBytes(afterTotal);

        if (afterTotal < OVER_LIMIT_BYTES) {
          setDidEnterStep4(false);
          await stageAndEnterFinalStep({
            items: currentItems,
            choice: 'lossless',
            resultsById: losslessPdfResults,
            imageResultsById: losslessImageResults,
            entrySource: 'normal',
            autoCopyToClipboard: false,
          });
          return;
        }

        setDidEnterStep4(true);
        setStep(4);
        if (
          basicStateRef.current.status === 'idle' ||
          strongColorStateRef.current.status === 'idle' ||
          strongGrayStateRef.current.status === 'idle' ||
          basicStateRef.current.status === 'error'
        ) {
          startBackgroundBasicAndStrong(currentItems);
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        const msg = err instanceof Error ? err.message : 'Could not prepare PDF attachments.';
        setStep3Error(msg);
      } finally {
        setStep3Busy(false);
      }
      return;
    }

    const activePromise = ensurePrecompressionRunning(currentItems);
    let enteredStep4Progressively = false;
    const slowTimer = window.setTimeout(() => {
      if (lastPrecompListSigRef.current === currentListSig && losslessStateRef.current.status === 'running') {
        enteredStep4Progressively = true;
        setDidEnterStep4(true);
        setStep(4);
      }
    }, FAST_LOSSLESS_THRESHOLD_MS);

    try {
      const outcome = await activePromise;
      window.clearTimeout(slowTimer);
      if (!outcome || lastPrecompListSigRef.current !== currentListSig) return;

      if (outcome.afterTotal < OVER_LIMIT_BYTES) {
        setDidEnterStep4(enteredStep4Progressively);
        await stageAndEnterFinalStep({
          items: currentItems,
          choice: 'lossless',
          resultsById: outcome.pdfResults,
          imageResultsById: outcome.imageResults,
          entrySource: 'normal',
          autoCopyToClipboard: false,
        });
        return;
      }

      setDidEnterStep4(true);
      setStep(4);
      if (
        basicStateRef.current.status === 'idle' ||
        strongColorStateRef.current.status === 'idle' ||
        strongGrayStateRef.current.status === 'idle'
      ) {
        startBackgroundBasicAndStrong(currentItems);
      }
    } catch (err) {
      window.clearTimeout(slowTimer);
      if (err instanceof Error && err.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : 'Could not prepare PDF attachments.';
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
    setModalDropNotice(null);

    bgCompressionAbortRef.current?.abort();
    strongGrayAbortRef.current?.abort();
    const controller = new AbortController();
    losslessAbortRef.current?.abort();
    losslessAbortRef.current = controller;

    try {
      // Make sure primary attachment reflects current Step 2 filename/scope if user hasn't committed yet
      let itemsToUse = step3AttachmentsRef.current;
      const queuedFiles = step1QueuedAttachmentsRef.current;
      if (queuedFiles.length > 0) {
        setStep1QueuedAttachments([]);
        itemsToUse = [...itemsToUse, ...queuedFiles];
      }

      if (step === 1 || (step === 2 && !configuringExtraTab && !editingExternalAttachment)) {
        const primaryScope =
          step === 1
            ? {
                kind: 'all' as const,
                pages: 'all' as const,
                label: `All pages (${primaryTargetDescriptor.numPages})`,
              }
            : activeScope;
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
              savedDir: primaryDocPath ? dirnameFromPath(primaryDocPath) ?? null : null,
              isSavedToDisk: Boolean(primaryDocPath),
              scope: primaryScope,
              workingBytes: sourcePdfBytes,
              savedBytes: null,
              annotations,
              defaultMeasureSettings,
              originalSizeBytes: getTargetSizeBytes(sourcePdfBytes, sourceFileSizeBytes),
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
                savedDir: null,
                isSavedToDisk: false,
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

      const losslessRun = await runCompressionForAllAttachments(
        itemsToUse,
        'lossless',
        false,
        controller.signal
      );
      if (controller.signal.aborted) return;

      lastPrecompListSigRef.current = itemsToUse.map(getAttachmentContentSig).join('|');
      setLosslessSummaryBeforeBytes(computeTotalBytesWithResults(itemsToUse));
      setLosslessSummaryAfterBytes(
        computeTotalBytesWithResults(itemsToUse, losslessRun.pdfResults, losslessRun.imageResults)
      );
      setLosslessState({
        status: 'done',
        resultsByAttachmentId: losslessRun.pdfResults,
        imageResultsByAttachmentId: losslessRun.imageResults,
      });
      await stageAndEnterFinalStep({
        items: itemsToUse,
        choice: 'lossless',
        resultsById: losslessRun.pdfResults,
        imageResultsById: losslessRun.imageResults,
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
    if (
      selectedCompression === 'basic' &&
      (basicState.status === 'done' || Object.keys(basicState.resultsByAttachmentId).length > 0)
    ) {
      return basicState.resultsByAttachmentId;
    }
    if (
      selectedCompression === 'strong' &&
      (activeStrongVariant.status === 'done' ||
        Object.keys(activeStrongVariant.resultsByAttachmentId).length > 0)
    ) {
      return activeStrongVariant.resultsByAttachmentId;
    }
    return losslessState.resultsByAttachmentId;
  }, [selectedCompression, basicState, activeStrongVariant, losslessState]);

  const activePreviewImageResults = useMemo<Record<string, CompressStandaloneImageResult>>(() => {
    if (
      selectedCompression === 'basic' &&
      (basicState.status === 'done' ||
        Object.keys(basicState.imageResultsByAttachmentId).length > 0)
    ) {
      return basicState.imageResultsByAttachmentId;
    }
    if (
      selectedCompression === 'strong' &&
      (activeStrongVariant.status === 'done' ||
        Object.keys(activeStrongVariant.imageResultsByAttachmentId).length > 0)
    ) {
      return activeStrongVariant.imageResultsByAttachmentId;
    }
    return {};
  }, [selectedCompression, basicState, activeStrongVariant]);

  const sortedStep4Attachments = useMemo(() => {
    const incompressible = attachments.filter((a) => !a.isPdf && !isCompressibleImageFileName(a.name));
    const pictures = attachments.filter((a) => !a.isPdf && isCompressibleImageFileName(a.name));
    const pdfs = attachments.filter((a) => a.isPdf);
    return [...incompressible, ...pictures, ...pdfs];
  }, [attachments]);

  const losslessTotalBytes = useMemo(
    () =>
      computeTotalBytesWithResults(
        attachments,
        losslessState.resultsByAttachmentId,
        losslessState.imageResultsByAttachmentId
      ),
    [attachments, losslessState, computeTotalBytesWithResults]
  );

  const losslessCompressibleBytes = useMemo(
    () =>
      computeCompressibleBytesWithResults(
        attachments,
        losslessState.resultsByAttachmentId,
        losslessState.imageResultsByAttachmentId
      ),
    [attachments, losslessState, computeCompressibleBytesWithResults]
  );

  const incompressibleAttachments = useMemo(
    () => attachments.filter((a) => !a.isPdf && !isCompressibleImageFileName(a.name)),
    [attachments]
  );

  const showIncompressibleDominanceWarning =
    losslessState.status === 'done' &&
    losslessTotalBytes >= OVER_LIMIT_BYTES &&
    losslessCompressibleBytes < NON_PDF_DOMINANT_PDF_CAP_BYTES &&
    incompressibleAttachments.length > 0;

  const basicTotalBytes = useMemo(
    () =>
      basicState.status === 'done'
        ? computeTotalBytesWithResults(
            attachments,
            basicState.resultsByAttachmentId,
            basicState.imageResultsByAttachmentId
          )
        : null,
    [attachments, basicState, computeTotalBytesWithResults]
  );

  const strongColorTotalBytes = useMemo(
    () =>
      strongColorState.status === 'done'
        ? computeTotalBytesWithResults(
            attachments,
            strongColorState.resultsByAttachmentId,
            strongColorState.imageResultsByAttachmentId
          )
        : null,
    [attachments, strongColorState, computeTotalBytesWithResults]
  );

  const strongTotalBytes = useMemo(
    () =>
      activeStrongVariant.status === 'done'
        ? computeTotalBytesWithResults(
            attachments,
            activeStrongVariant.resultsByAttachmentId,
            activeStrongVariant.imageResultsByAttachmentId
          )
        : null,
    [attachments, activeStrongVariant, computeTotalBytesWithResults]
  );

  const strongGrayTotalBytes = useMemo(
    () =>
      strongGrayState.status === 'done'
        ? computeTotalBytesWithResults(
            attachments,
            strongGrayState.resultsByAttachmentId,
            strongGrayState.imageResultsByAttachmentId
          )
        : null,
    [attachments, strongGrayState, computeTotalBytesWithResults]
  );

  // Smart default selection on Step 4 as background results finish (unless user manually picked)
  useEffect(() => {
    if (userPickedCompressionRef.current) return;
    if (losslessState.status !== 'done') return;

    if (basicState.status === 'done' && basicTotalBytes !== null) {
      if (basicTotalBytes < SMART_FIT_LIMIT_BYTES) {
        setSelectedCompression('basic');
        return;
      }
      if (strongColorState.status === 'done' && strongColorTotalBytes !== null) {
        if (strongColorTotalBytes < SMART_FIT_LIMIT_BYTES) {
          setSelectedCompression('strong');
          setStrongKeepColor(true);
          return;
        }
        if (strongGrayState.status === 'done' && strongGrayTotalBytes !== null) {
          if (strongGrayTotalBytes < SMART_FIT_LIMIT_BYTES) {
            setSelectedCompression('strong');
            setStrongKeepColor(false);
          } else if (strongGrayTotalBytes > PROBABLE_LIMIT_BYTES) {
            setSelectedCompression('cloud');
          } else {
            setSelectedCompression('strong');
            setStrongKeepColor(false);
          }
        }
      }
    }
  }, [
    losslessState.status,
    basicState.status,
    basicTotalBytes,
    strongColorState.status,
    strongColorTotalBytes,
    strongGrayState.status,
    strongGrayTotalBytes,
  ]);

  const recommendCloudUpload =
    strongGrayState.status === 'done' &&
    strongGrayTotalBytes !== null &&
    strongGrayTotalBytes > PROBABLE_LIMIT_BYTES;

  const originalTotalBytes = useMemo(
    () => computeTotalBytesWithResults(attachments),
    [attachments, computeTotalBytesWithResults]
  );

  const basicSpecs = useMemo(
    () => aggregateSpecs(basicState.resultsByAttachmentId, 'basic', false, attachments),
    [basicState.resultsByAttachmentId, attachments]
  );

  const strongSpecs = useMemo(
    () =>
      aggregateSpecs(
        activeStrongVariant.resultsByAttachmentId,
        'strong',
        strongKeepColor === false,
        attachments
      ),
    [activeStrongVariant.resultsByAttachmentId, strongKeepColor, attachments]
  );

  const handleSelectStrongColorAnswer = (keepColor: boolean) => {
    userPickedCompressionRef.current = true;
    setStrongKeepColor(keepColor);
    if (!keepColor) {
      if (strongGrayState.status === 'idle' || strongGrayState.status === 'error') {
        triggerStrongGrayscale(attachments);
      }
    }
  };

  const handleProceedFromStep4 = async (overrideChoice?: CompressionChoice) => {
    if (step4Busy) return;
    // Immediately stop any background compression workers so Step 4 -> Final Step is instant
    bgCompressionAbortRef.current?.abort();
    strongGrayAbortRef.current?.abort();
    setBasicState((prev) => (prev.status === 'running' ? { ...prev, status: 'idle' } : prev));
    setStrongColorState((prev) => (prev.status === 'running' ? { ...prev, status: 'idle' } : prev));
    setStrongGrayState((prev) => (prev.status === 'running' ? { ...prev, status: 'idle' } : prev));

    const choice = overrideChoice ?? selectedCompression;
    setStep4Busy(true);
    setStep4Error(null);

    try {
      let chosenPdfResults = losslessState.resultsByAttachmentId;
      let chosenImageResults: Record<string, CompressStandaloneImageResult> = {};
      if (choice === 'basic') {
        if (basicState.status !== 'done') {
          const ctrl = new AbortController();
          const run = await runCompressionForAllAttachments(attachments, 'basic', false, ctrl.signal);
          chosenPdfResults = run.pdfResults;
          chosenImageResults = run.imageResults;
          setBasicState({
            status: 'done',
            resultsByAttachmentId: run.pdfResults,
            imageResultsByAttachmentId: run.imageResults,
          });
        } else {
          chosenPdfResults = basicState.resultsByAttachmentId;
          chosenImageResults = basicState.imageResultsByAttachmentId;
        }
      } else if (choice === 'strong') {
        const useGray = strongKeepColor === false;
        const variant = useGray ? strongGrayState : strongColorState;
        if (variant.status !== 'done') {
          const ctrl = new AbortController();
          const run = await runCompressionForAllAttachments(attachments, 'strong', useGray, ctrl.signal);
          chosenPdfResults = run.pdfResults;
          chosenImageResults = run.imageResults;
          if (useGray) {
            setStrongGrayState({
              status: 'done',
              resultsByAttachmentId: run.pdfResults,
              imageResultsByAttachmentId: run.imageResults,
            });
          } else {
            setStrongColorState({
              status: 'done',
              resultsByAttachmentId: run.pdfResults,
              imageResultsByAttachmentId: run.imageResults,
            });
          }
        } else {
          chosenPdfResults = variant.resultsByAttachmentId;
          chosenImageResults = variant.imageResultsByAttachmentId;
        }
      } else {
        // 'cloud' or 'lossless' -> keep Lossless / original quality
        chosenPdfResults = losslessState.resultsByAttachmentId;
        chosenImageResults = {};
      }

      await stageAndEnterFinalStep({
        items: attachments,
        choice,
        resultsById: chosenPdfResults,
        imageResultsById: chosenImageResults,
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
        finalCompressionUsed === 'cloud'
          ? `Copied ${readyPaths.length} ${readyPaths.length === 1 ? 'file' : 'files'} to clipboard — press Ctrl+V to paste.`
          : `Copied ${readyPaths.length} ${readyPaths.length === 1 ? 'file' : 'files'} to clipboard — press Ctrl+V in your email.`
      );
    } catch (err) {
      console.error('copyFilesToClipboard failed:', err);
      setFinalError('Could not copy files to the OS clipboard.');
    }
  };

  const handleStartNativeDrag = async () => {
    if (!desktop?.startFileDrag || readyPaths.length === 0) return;
    setFinalError(null);
    isDraggingOutRef.current = true;
    browserDragDepthRef.current = 0;
    setIsModalDragHovering(false);
    setIsDraggingOut(true);
    try {
      await desktop.startFileDrag(readyPaths);
    } catch (err) {
      console.error('startFileDrag failed:', err);
      setFinalError('Could not start native file drag.');
    } finally {
      lastDragOutEndAtRef.current = Date.now();
      isDraggingOutRef.current = false;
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
        const mime = f.isPdf
          ? 'application/pdf'
          : /\.(jpe?g)$/i.test(f.name)
          ? 'image/jpeg'
          : 'application/octet-stream';
        triggerFileDownload(f.bytes, f.name, mime);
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
        if (f.browserFile && !f.isLossyCompressed) {
          shareFiles.push(f.browserFile);
        } else if (f.bytes) {
          const copy = new Uint8Array(f.bytes.byteLength);
          copy.set(f.bytes);
          const mime = f.isPdf
            ? 'application/pdf'
            : /\.(jpe?g)$/i.test(f.name)
            ? 'image/jpeg'
            : 'application/octet-stream';
          shareFiles.push(new File([copy.buffer], f.name, { type: mime }));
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
          f.savedDir ?? dirnameFromPath(primaryDocPath) ?? undefined
        );
      }
    } finally {
      setIsSavingCompressedCopy(false);
    }
  };

  const hasLossyCompressedOutput =
    (finalCompressionUsed === 'basic' || finalCompressionUsed === 'strong') &&
    stagedFiles.some((f) => f.isPdf && f.isLossyCompressed && Boolean(f.bytes));
  const lossyOutputHasSavedLocation = stagedFiles.some(
    (f) => f.isPdf && f.isLossyCompressed && f.isSavedToDisk
  );

  // =========================================================================
  // BACK BUTTON LOGIC (EVERY STEP PAST ENTRY STEP)
  // =========================================================================

  const showBackButton = useMemo(() => {
    if (showAllSettings) return false;
    // Never show Back on Step 1 (even when adding/editing an open tab)
    if (step === 1) return false;
    if (editingExternalAttachment) return true;
    if (step === 2) {
      // Only show Back on Step 2 when Step 2 had a Step 1 (multi-page PDF)
      return activeTarget.numPages > 1;
    }
    if (configuringExtraTab || editingAttachmentId) {
      return true;
    }
    return true;
  }, [
    showAllSettings,
    step,
    editingExternalAttachment,
    activeTarget.numPages,
    configuringExtraTab,
    editingAttachmentId,
  ]);

  const handleBack = () => {
    if (isAnyBlockingWork) return;
    setStep1Error(null);
    setStep2Error(null);
    setStep3Error(null);
    setStep3Notice(null);
    setModalDropNotice(null);
    setStep4Error(null);
    setFinalError(null);

    if (editingExternalAttachment) {
      setEditingExternalAttachment(null);
      setEditingAttachmentId(null);
      editInitialRef.current = null;
      setStep(3);
      return;
    }

    if (editingAttachmentId) {
      if (step === 2 && activeTarget.numPages > 1) {
        setStep1HasPreselection(true);
        setStep(1);
        return;
      }
      setEditingAttachmentId(null);
      setConfiguringExtraTab(null);
      setRoutedOpenTabNotice(null);
      editInitialRef.current = null;
      setStep(3);
      return;
    }

    if (configuringExtraTab) {
      if (step === 2 && configuringExtraTab.numPages > 1) {
        setStep1HasPreselection(true);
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
      if (didEnterStep4 || losslessTotalBytes >= OVER_LIMIT_BYTES) {
        const priorityTier: 'basic' | 'strong-color' | 'strong-gray' =
          selectedCompression === 'strong'
            ? strongKeepColor === false
              ? 'strong-gray'
              : 'strong-color'
            : 'basic';
        setDidEnterStep4(true);
        setStep(4);
        void ensurePrecompressionRunning(step3AttachmentsRef.current, {
          priorityTier,
          forceLossyTiers: true,
        });
      } else {
        setStep(3);
      }
      return;
    }
    if (step === 4) {
      losslessAbortRef.current?.abort();
      bgCompressionAbortRef.current?.abort();
      strongGrayAbortRef.current?.abort();
      setBasicState((prev) => (prev.status === 'running' ? { ...prev, status: 'idle' } : prev));
      setStrongColorState((prev) => (prev.status === 'running' ? { ...prev, status: 'idle' } : prev));
      setStrongGrayState((prev) => (prev.status === 'running' ? { ...prev, status: 'idle' } : prev));
      setStep(3);
      return;
    }
    if (step === 3) {
      // Navigate back to edit the most recent (last) attachment in the list
      const lastAtt = attachments[attachments.length - 1];
      if (lastAtt) {
        handleEditAttachment(lastAtt, { startAtStep2: true });
        return;
      }
      setStep(2);
      return;
    }
    if (step === 2 && primaryTargetDescriptor.numPages > 1) {
      setStep1HasPreselection(true);
      setStep(1);
    }
  };

  const handleRequestClose = () => {
    if (isAnyBlockingWork) return;
    losslessAbortRef.current?.abort();
    bgCompressionAbortRef.current?.abort();
    strongGrayAbortRef.current?.abort();
    setPreviewState(null);
    destroyPreviewCachedDoc();
    onClose();
  };

  const fileCount = stagedFiles.length;
  const isCloudUploadFinal = finalCompressionUsed === 'cloud';
  const copyButtonLabel = useMemo(() => {
    if (finalStepEntrySource === 'fast-track') {
      return `${fileCount} ${fileCount === 1 ? 'File' : 'Files'} already copied!`;
    }
    if (finalCompressionUsed === 'cloud') {
      if (copiedToClipboard) {
        return `Copied ${fileCount} ${fileCount === 1 ? 'File' : 'Files'} to Clipboard (Ctrl+V to paste)`;
      }
      return `Copy ${fileCount} ${fileCount === 1 ? 'File' : 'Files'} to Clipboard (Ctrl+V to paste)`;
    }
    if (copiedToClipboard) {
      return `Copied ${fileCount} ${fileCount === 1 ? 'File' : 'Files'} to Clipboard (Ctrl+V pastes ${fileCount} ${fileCount === 1 ? 'attachment' : 'attachments'} in Email)`;
    }
    return `Copy ${fileCount} ${fileCount === 1 ? 'File' : 'Files'} to Clipboard (Ctrl+V pastes ${fileCount} ${fileCount === 1 ? 'attachment' : 'attachments'} in Email)`;
  }, [finalStepEntrySource, finalCompressionUsed, copiedToClipboard, fileCount]);

  // =========================================================================
  // ATTACHMENT PREVIEW MODAL DATA & HANDLERS
  // =========================================================================

  const openAttachmentPreview = useCallback(
    (
      source: PreviewSourceContext,
      initialItemId?: string | null,
      initialTier: PreviewCompressionTier = 'original'
    ) => {
      setPreviewState({
        source,
        initialItemId: initialItemId ?? null,
        initialTier,
      });
    },
    []
  );

  const mapVariantStatus = (
    status: CompressionVariantRecord['status']
  ): 'ready' | 'running' | 'idle' | 'error' => {
    if (status === 'done') return 'ready';
    return status;
  };

  const previewItems = useMemo<PreviewAttachmentItem[]>(() => {
    if (!previewState) return [];

    if (previewState.source === 'final') {
      return stagedFiles.map((f) => ({
        id: f.id,
        name: f.name,
        isPdf: f.isPdf,
        savedPath: f.savedPath,
        savedDir: f.savedDir,
        displayFolder: f.isSavedToDisk
          ? formatTrimmedDisplayFilePath(f.savedPath, f.savedDir, '').replace(/[\\/]+$/, '') || f.savedDir
          : null,
        originalSizeBytes: f.sizeBytes,
        bytes: f.bytes ?? null,
        resolveBytes: async () => {
          if (f.bytes) return f.bytes;
          const readPath = f.actualPath || f.savedPath;
          if (readPath && desktop?.readFileFromPath) {
            try {
              const loaded = await desktop.readFileFromPath(readPath);
              if (loaded?.bytes) return loaded.bytes;
            } catch {
              // ignore read error
            }
          }
          if (f.browserFile) {
            try {
              return new Uint8Array(await f.browserFile.arrayBuffer());
            } catch {
              // ignore read error
            }
          }
          return null;
        },
      }));
    }

    const sourceList = previewState.source === 'step4' ? sortedStep4Attachments : attachments;
    return sourceList.map((att) => {
      const losslessPdf = att.isPdf ? losslessState.resultsByAttachmentId[att.id] : undefined;
      const basicPdf = att.isPdf ? basicState.resultsByAttachmentId[att.id] : undefined;
      const strongColorPdf = att.isPdf ? strongColorState.resultsByAttachmentId[att.id] : undefined;
      const strongGrayPdf = att.isPdf ? strongGrayState.resultsByAttachmentId[att.id] : undefined;

      const isPic = !att.isPdf && isCompressibleImageFileName(att.name);
      const basicImg = isPic ? basicState.imageResultsByAttachmentId[att.id] : undefined;
      const strongColorImg = isPic ? strongColorState.imageResultsByAttachmentId[att.id] : undefined;
      const strongGrayImg = isPic ? strongGrayState.imageResultsByAttachmentId[att.id] : undefined;

      const baseBytes = att.savedBytes ?? att.workingBytes ?? null;
      const hasDiskSave = Boolean(att.isSavedToDisk ?? att.savedPath);
      const effectiveSavedDir = hasDiskSave
        ? att.savedDir || dirnameFromPath(att.savedPath) || null
        : null;

      const resolveBytes = async (): Promise<Uint8Array | null> => {
        if (baseBytes) return baseBytes;
        if (att.savedPath && desktop?.readFileFromPath) {
          try {
            const loaded = await desktop.readFileFromPath(att.savedPath);
            if (loaded?.bytes) return loaded.bytes;
          } catch {
            // ignore read error
          }
        }
        if (att.tabId && onEnsureTabBytesSynced) {
          try {
            const synced = await onEnsureTabBytesSynced(att.tabId);
            if (synced) return synced;
          } catch {
            // ignore sync error
          }
        }
        if (att.browserFile) {
          try {
            return new Uint8Array(await att.browserFile.arrayBuffer());
          } catch {
            // ignore read error
          }
        }
        return null;
      };

      const item: PreviewAttachmentItem = {
        id: att.id,
        name: att.name,
        isPdf: att.isPdf,
        savedPath: hasDiskSave ? att.savedPath : null,
        savedDir: effectiveSavedDir,
        displayFolder: effectiveSavedDir
          ? formatTrimmedDisplayFilePath(att.savedPath, effectiveSavedDir, '').replace(/[\\/]+$/, '') ||
            effectiveSavedDir
          : null,
        originalSizeBytes: att.originalSizeBytes,
        bytes: losslessPdf?.compressedBytes ?? baseBytes,
        resolveBytes,
      };

      if (previewState.source === 'step4') {
        item.tiers = {
          original: {
            bytes: losslessPdf?.compressedBytes ?? baseBytes,
            fileName: att.name,
            sizeBytes: losslessPdf?.compressedSize ?? att.originalSizeBytes,
            status: att.isPdf ? mapVariantStatus(losslessState.status) : 'ready',
          },
          basic: {
            bytes: basicPdf?.compressedBytes ?? (basicImg?.wasCompressed ? basicImg.compressedBytes : baseBytes),
            fileName: basicImg?.wasCompressed ? basicImg.outputFileName : att.name,
            sizeBytes:
              basicPdf?.compressedSize ??
              (basicImg ? basicImg.compressedSize : att.originalSizeBytes),
            status:
              att.isPdf || isPic
                ? basicPdf || basicImg
                  ? 'ready'
                  : mapVariantStatus(basicState.status)
                : 'ready',
          },
          'strong-color': {
            bytes:
              strongColorPdf?.compressedBytes ??
              (strongColorImg?.wasCompressed ? strongColorImg.compressedBytes : baseBytes),
            fileName: strongColorImg?.wasCompressed ? strongColorImg.outputFileName : att.name,
            sizeBytes:
              strongColorPdf?.compressedSize ??
              (strongColorImg ? strongColorImg.compressedSize : att.originalSizeBytes),
            status:
              att.isPdf || isPic
                ? strongColorPdf || strongColorImg
                  ? 'ready'
                  : mapVariantStatus(strongColorState.status)
                : 'ready',
          },
          'strong-gray': {
            bytes:
              strongGrayPdf?.compressedBytes ??
              (strongGrayImg?.wasCompressed ? strongGrayImg.compressedBytes : baseBytes),
            fileName: strongGrayImg?.wasCompressed ? strongGrayImg.outputFileName : att.name,
            sizeBytes:
              strongGrayPdf?.compressedSize ??
              (strongGrayImg ? strongGrayImg.compressedSize : att.originalSizeBytes),
            status:
              att.isPdf || isPic
                ? strongGrayPdf || strongGrayImg
                  ? 'ready'
                  : mapVariantStatus(strongGrayState.status)
                : 'ready',
          },
        };
      }

      return item;
    });
  }, [
    previewState,
    stagedFiles,
    sortedStep4Attachments,
    attachments,
    losslessState,
    basicState,
    strongColorState,
    strongGrayState,
    desktop,
  ]);

  const previewTierTotals = useMemo(
    () => ({
      original: {
        totalBytes: losslessTotalBytes,
        status: mapVariantStatus(losslessState.status),
      },
      basic: {
        totalBytes: basicTotalBytes,
        status: mapVariantStatus(basicState.status),
      },
      'strong-color': {
        totalBytes: strongColorTotalBytes,
        status: mapVariantStatus(strongColorState.status),
      },
      'strong-gray': {
        totalBytes: strongGrayTotalBytes,
        status: mapVariantStatus(strongGrayState.status),
      },
    }),
    [
      losslessTotalBytes,
      losslessState.status,
      basicTotalBytes,
      basicState.status,
      strongColorTotalBytes,
      strongColorState.status,
      strongGrayTotalBytes,
      strongGrayState.status,
    ]
  );

  const handleRequestPreviewTierCompute = useCallback(
    (tier: PreviewCompressionTier) => {
      if (tier === 'strong-gray') {
        triggerStrongGrayscale(step3AttachmentsRef.current);
      } else if (tier === 'basic' || tier === 'strong-color') {
        startBackgroundBasicAndStrong(step3AttachmentsRef.current, tier);
      }
    },
    [startBackgroundBasicAndStrong, triggerStrongGrayscale]
  );

  const handleUsePreviewCompressionTier = useCallback(
    (tier: PreviewCompressionTier) => {
      userPickedCompressionRef.current = true;
      if (tier === 'original') {
        setSelectedCompression('cloud');
      } else if (tier === 'basic') {
        setSelectedCompression('basic');
      } else if (tier === 'strong-color') {
        setSelectedCompression('strong');
        setStrongKeepColor(true);
      } else if (tier === 'strong-gray') {
        setSelectedCompression('strong');
        setStrongKeepColor(false);
        if (strongGrayStateRef.current.status === 'idle' || strongGrayStateRef.current.status === 'error') {
          triggerStrongGrayscale(step3AttachmentsRef.current);
        }
      }
    },
    [triggerStrongGrayscale]
  );

  // =========================================================================
  // SPECS PANEL RENDERER (BASIC & STRONG)
  // =========================================================================

  const renderSpecsPanel = (tier: 'basic' | 'strong', specs: AggregatedSpecs, isRunning: boolean) => {
    const qualityLabel = tier === 'basic' ? 'High (82%)' : 'Medium (70%)';
    const isVectorDominant =
      specs.compressedPdfBytesTotal > 0 &&
      specs.sizeBreakdown.vectorAndContentBytes / specs.compressedPdfBytesTotal > 0.6;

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

        {/* Detailed PDF Size Breakdown */}
        <div className="pt-1.5 mt-1.5 border-t border-slate-200 space-y-1">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            Size Breakdown
          </div>
          <div className="grid grid-cols-[175px_1fr] gap-y-1 gap-x-2">
            <span className="text-slate-500">Vector drawings &amp; page content</span>
            <span className="font-mono tabular-nums text-slate-900">
              {formatMb(specs.sizeBreakdown.vectorAndContentBytes)}
            </span>

            <span className="text-slate-500">Images</span>
            <span className="font-mono tabular-nums text-slate-900">
              {formatMb(specs.sizeBreakdown.imageBytesTotal)}
            </span>

            {specs.sizeBreakdown.skippedImageCount > 0 && (
              <>
                <span className="text-slate-500">Skipped images</span>
                <span className="font-mono tabular-nums text-slate-900">
                  {specs.sizeBreakdown.skippedImageCount} (
                  {formatMb(specs.sizeBreakdown.skippedImageBytes)})
                </span>
                {Object.keys(specs.sizeBreakdown.skippedImageReasons).length > 0 && (
                  <div className="col-span-2 pl-3 -mt-0.5 space-y-0.5 text-[10px] text-slate-600">
                    {Object.entries(specs.sizeBreakdown.skippedImageReasons)
                      .sort((a, b) => b[1].bytes - a[1].bytes)
                      .map(([reason, stats]) => (
                        <div key={reason} className="flex items-center justify-between gap-2">
                          <span className="truncate">· {reason}</span>
                          <span className="font-mono tabular-nums shrink-0 text-slate-700">
                            {stats.count} ({formatMb(stats.bytes)})
                          </span>
                        </div>
                      ))}
                  </div>
                )}
              </>
            )}

            <span className="text-slate-500">Fonts</span>
            <span className="font-mono tabular-nums text-slate-900">
              {formatMb(specs.sizeBreakdown.fontBytes)}
            </span>

            <span className="text-slate-500">Other</span>
            <span className="font-mono tabular-nums text-slate-900">
              {formatMb(specs.sizeBreakdown.otherBytes)}
            </span>
            {specs.sizeBreakdown.otherTopCategories.length > 0 && (
              <div className="col-span-2 pl-3 -mt-0.5 space-y-0.5 text-[10px] text-slate-600">
                {specs.sizeBreakdown.otherTopCategories.map((cat) => (
                  <div key={cat.label} className="flex items-center justify-between gap-2">
                    <span className="truncate">· {cat.label}</span>
                    <span className="font-mono tabular-nums shrink-0 text-slate-700">
                      {cat.count} ({formatMb(cat.bytes)})
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {isVectorDominant && (
            <p className="pt-1 text-[11px] font-medium text-amber-800 leading-snug">
              Most of this PDF is vector graphics/linework, which image compression cannot shrink.
            </p>
          )}
        </div>

        {(specs.hezProjectBytesRemoved > 0 ||
          attachments.some((a) => a.isPdf && (a.annotations?.length ?? 0) > 0)) && (
          <p className="pt-1.5 mt-1 border-t border-slate-200 text-[11px] text-slate-600 leading-snug">
            HezPDF editing will be removed for size ({formatMb(specs.hezProjectBytesRemoved)}), but
            you will not have to save it that way.
          </p>
        )}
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
                  setEditingAttachmentId(null);
                  setEditingExternalAttachment(null);
                  editInitialRef.current = null;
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
                setEditingAttachmentId(null);
                setEditingExternalAttachment(null);
                editInitialRef.current = null;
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
                setEditingAttachmentId(null);
                setEditingExternalAttachment(null);
                editInitialRef.current = null;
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
              onClick={() => {
                userPickedCompressionRef.current = true;
                setSelectedCompression('basic');
              }}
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
              onClick={() => {
                userPickedCompressionRef.current = true;
                setSelectedCompression('strong');
              }}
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
              onClick={() => {
                userPickedCompressionRef.current = true;
                setSelectedCompression('cloud');
              }}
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
    <>
    <OverlayPortal id={`email-compress-modal-${activeTabId}`}>
      {({ zIndex, bringToFront }) => (
        <div
          ref={modalPanelRef}
          role="dialog"
          aria-modal="false"
          aria-labelledby={`hez-email-compress-title-${activeTabId}`}
          data-overlay-floating="true"
          data-search-target="email-compress-panel"
          onPointerDownCapture={bringToFront}
          onDragEnter={(e) => {
            if (isInternalDragOutActive(e.dataTransfer)) {
              e.preventDefault();
              e.stopPropagation();
              if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
              browserDragDepthRef.current = 0;
              setIsModalDragHovering(false);
              return;
            }
            if (!e.dataTransfer?.types?.includes('Files')) return;
            e.preventDefault();
            e.stopPropagation();
            browserDragDepthRef.current += 1;
            setIsModalDragHovering(true);
          }}
          onDragOver={(e) => {
            if (isInternalDragOutActive(e.dataTransfer)) {
              e.preventDefault();
              e.stopPropagation();
              if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
              browserDragDepthRef.current = 0;
              setIsModalDragHovering(false);
              return;
            }
            if (!e.dataTransfer?.types?.includes('Files')) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'copy';
            setIsModalDragHovering(true);
          }}
          onDragLeave={(e) => {
            e.stopPropagation();
            browserDragDepthRef.current = Math.max(0, browserDragDepthRef.current - 1);
            if (browserDragDepthRef.current === 0) {
              setIsModalDragHovering(false);
            }
          }}
          onDrop={(e) => void handleBrowserDroppedFiles(e)}
          style={{
            ...panelPositionStyle,
            zIndex: Math.max(zIndex, OVERLAY_TIER_Z.BASE),
          }}
          className={`fixed pointer-events-auto bg-white rounded-xl shadow-2xl flex flex-col overflow-hidden transition-colors ${
            isModalDragHovering
              ? step === 2 && !showAllSettings
                ? 'border-2 border-amber-400 ring-4 ring-amber-400/25'
                : 'border-2 border-blue-500 ring-4 ring-blue-500/25'
              : 'border border-slate-200/90 ring-1 ring-slate-900/15'
          } ${isVisible ? '' : 'hidden'}`}
        >
            {/* FULL-MODAL STEP-AWARE DRAG OVERLAY */}
            {isModalDragHovering && (
              <div
                className={`pointer-events-none absolute inset-0 z-30 flex items-center justify-center p-6 backdrop-blur-[2px] ${
                  step === 2 && !showAllSettings ? 'bg-amber-50/90' : 'bg-blue-50/90'
                }`}
              >
                <div
                  className={`w-full max-w-md rounded-2xl border-2 border-dashed px-6 py-8 text-center shadow-lg ${
                    step === 2 && !showAllSettings
                      ? 'border-amber-400 bg-white/90 text-amber-950'
                      : 'border-blue-400 bg-white/90 text-blue-950'
                  }`}
                >
                  <div
                    className={`mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full ${
                      step === 2 && !showAllSettings
                        ? 'bg-amber-100 text-amber-700'
                        : 'bg-blue-100 text-blue-700'
                    }`}
                  >
                    {step === 2 && !showAllSettings ? (
                      <FolderOpen className="w-6 h-6" />
                    ) : (
                      <Upload className="w-6 h-6" />
                    )}
                  </div>
                  <div className="text-sm font-bold">
                    {step === 2 && !showAllSettings
                      ? 'Drop a destination folder here'
                      : 'Drop files here to add as attachments'}
                  </div>
                  <div
                    className={`mt-1 text-xs ${
                      step === 2 && !showAllSettings ? 'text-amber-800/90' : 'text-blue-800/90'
                    }`}
                  >
                    {step === 2 && !showAllSettings
                      ? 'Sets where your file will be saved'
                      : step === 1 && !showAllSettings
                      ? 'Open tabs will ask for pages & save options next; other files queue for Step 3'
                      : 'PDFs, images, and any other files'}
                  </div>
                </div>
              </div>
            )}

            {/* PERSISTENT TOP HEADER (EVERY STEP) */}
            <div
              onPointerDown={handleHeaderPointerDown}
              className="shrink-0 flex items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-200 bg-slate-50 cursor-grab active:cursor-grabbing select-none"
            >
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
                    · {editingAttachmentId ? 'Editing' : 'Adding'}{' '}
                    {configuringExtraTab.originalFileName}
                  </span>
                )}
                {!configuringExtraTab && editingExternalAttachment && (
                  <span className="text-[11px] text-blue-700 font-medium truncate">
                    · Editing {editingExternalAttachment.name}
                  </span>
                )}
                {!configuringExtraTab && !editingExternalAttachment && editingAttachmentId && (
                  <span className="text-[11px] text-blue-700 font-medium truncate">
                    · Editing {primaryTargetDescriptor.originalFileName}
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
              {modalDropNotice && (
                <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <span>{modalDropNotice}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setModalDropNotice(null)}
                    aria-label="Dismiss drop notice"
                    className="p-0.5 text-amber-700 hover:text-amber-950 rounded hover:bg-amber-100 cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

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
                            {formatMb(getTargetSizeBytes(activeTarget.pdfBytes, activeTarget.fileSizeBytes))}
                          </span>
                        </p>
                      </div>

                      <div className="space-y-2">
                        {/* All pages */}
                        <button
                          type="button"
                          onClick={handleSelectScopeAll}
                          className={`w-full flex items-center justify-between gap-3 px-3.5 py-3 rounded-lg border text-left transition-colors cursor-pointer group ${
                            (step1HasPreselection || Boolean(editingAttachmentId)) &&
                            activeScope.kind === 'all'
                              ? 'border-blue-400 bg-blue-50/40 hover:bg-blue-50/70'
                              : 'border-slate-200 bg-white hover:border-blue-400 hover:bg-blue-50/50'
                          }`}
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
                          className={`w-full flex items-center justify-between gap-3 px-3.5 py-3 rounded-lg border text-left transition-colors cursor-pointer group ${
                            (step1HasPreselection || Boolean(editingAttachmentId)) &&
                            activeScope.kind === 'current'
                              ? 'border-blue-400 bg-blue-50/40 hover:bg-blue-50/70'
                              : 'border-slate-200 bg-white hover:border-blue-400 hover:bg-blue-50/50'
                          }`}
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
                            className={`w-full flex items-center justify-between gap-3 px-3.5 py-3 rounded-lg border text-left transition-colors cursor-pointer group ${
                              (step1HasPreselection || Boolean(editingAttachmentId)) &&
                              activeScope.kind === 'queue' &&
                              activeScope.queueName === q.name
                                ? 'border-blue-400 bg-blue-50/40 hover:bg-blue-50/70'
                                : 'border-slate-200 bg-white hover:border-blue-400 hover:bg-blue-50/50'
                            }`}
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

                        {/* These pages: inline range input + embedded arrow & live Gmail-style suggestion */}
                        <div
                          className={`rounded-lg border px-3.5 py-3 space-y-2 ${
                            (step1HasPreselection || Boolean(editingAttachmentId)) &&
                            activeScope.kind === 'custom'
                              ? 'border-blue-400 bg-blue-50/40'
                              : 'border-slate-200 bg-white'
                          }`}
                        >
                          <div className="text-xs font-semibold text-slate-900">These pages:</div>
                          <div className="relative">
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
                              className="w-full pl-2.5 pr-9 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white focus:outline-none focus:border-blue-500"
                            />
                            <button
                              type="button"
                              onClick={handleSelectScopeCustom}
                              aria-label="Send entered pages"
                              className={`absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded transition-colors ${
                                parsedCustomPages.length > 0
                                  ? 'text-slate-500 hover:text-blue-600 hover:bg-slate-100 cursor-pointer'
                                  : 'text-slate-300 cursor-default'
                              }`}
                            >
                              <ArrowRight className="w-4 h-4" />
                            </button>
                          </div>
                          {trimmedCustomRange.length > 0 &&
                            (parsedCustomPages.length > 0 ? (
                              <button
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={handleSelectScopeCustom}
                                className="w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-md border border-slate-200 bg-slate-50 hover:border-blue-300 hover:bg-blue-50/70 text-left transition-colors cursor-pointer group"
                              >
                                <span className="text-xs text-slate-700 group-hover:text-blue-800 truncate">
                                  Use pages &quot;{trimmedCustomRange}&quot;
                                  <span className="ml-1.5 text-[11px] text-slate-400 tabular-nums">
                                    ({parsedCustomPages.length}{' '}
                                    {parsedCustomPages.length === 1 ? 'page' : 'pages'})
                                  </span>
                                </span>
                                <span className="text-[10px] font-medium text-slate-400 group-hover:text-blue-600 shrink-0 tracking-wide">
                                  Press ENTER
                                </span>
                              </button>
                            ) : (
                              <div className="px-2.5 py-1.5 rounded-md border border-amber-200/80 bg-amber-50/60 text-[11px] text-amber-800">
                                No valid pages found in &quot;{trimmedCustomRange}&quot; (1–
                                {activeTarget.numPages})
                              </div>
                            ))}
                        </div>
                      </div>

                      {step1Error && (
                        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                          {step1Error}
                        </div>
                      )}

                      {totalStep1Queued > 0 && (
                        <div className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-[11px] font-medium text-blue-800">
                          <Paperclip className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                          <span>
                            {step1QueuedOpenTabs.length > 0 && step1QueuedAttachments.length === 0
                              ? `${step1QueuedOpenTabs.length} open ${
                                  step1QueuedOpenTabs.length === 1 ? 'tab' : 'tabs'
                                } queued — will ask for pages, name & folder next`
                              : step1QueuedOpenTabs.length > 0 && step1QueuedAttachments.length > 0
                              ? `${step1QueuedOpenTabs.length} open ${
                                  step1QueuedOpenTabs.length === 1 ? 'tab' : 'tabs'
                                } queued (pages, name & folder next) + ${
                                  step1QueuedAttachments.length
                                } extra ${
                                  step1QueuedAttachments.length === 1 ? 'file' : 'files'
                                } queued for Step 3`
                              : `${step1QueuedAttachments.length} extra ${
                                  step1QueuedAttachments.length === 1 ? 'file' : 'files'
                                } queued — will appear in Step 3`}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ============================================================ */}
                  {/* STEP 2 — NAME, LOCATION & SAVE (OR EXTERNAL FILENAME EDIT)   */}
                  {/* ============================================================ */}
                  {step === 2 && editingExternalAttachment && (
                    <div className="space-y-4">
                      <div>
                        <h4 className="text-sm font-semibold text-slate-900">
                          Edit Attachment Filename
                        </h4>
                        <p className="text-[11px] text-slate-500">
                          External file · Updates how this file is named when attached
                        </p>
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor={`hez-email-ext-filename-${activeTabId}`}
                          className="block text-xs font-semibold text-slate-700"
                        >
                          Attachment Filename
                        </label>
                        <div className="relative">
                          <input
                            id={`hez-email-ext-filename-${activeTabId}`}
                            type="text"
                            value={step2FileName}
                            onChange={(e) => {
                              setStep2FileName(e.target.value);
                              if (step2Error) setStep2Error(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleStep2SaveExternalEdit();
                              }
                            }}
                            className="w-full pl-3 pr-8 py-2 text-xs font-mono border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:border-blue-500"
                          />
                          <Pencil className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                        </div>
                      </div>

                      {editingExternalAttachment.savedPath && (
                        <div className="rounded-lg border border-slate-200 bg-slate-50/80 px-3 py-2 text-[11px] text-slate-600 space-y-0.5">
                          <div className="font-semibold text-slate-700">Source file on PC</div>
                          <div className="font-mono break-all text-slate-600">
                            {editingExternalAttachment.savedPath}
                          </div>
                        </div>
                      )}

                      {step2Error && (
                        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                          {step2Error}
                        </div>
                      )}
                    </div>
                  )}

                  {step === 2 && !editingExternalAttachment && (
                    <div className="space-y-4">
                      <div>
                        <h4 className="text-sm font-semibold text-slate-900">
                          {activeScope.label}
                          {!isAllPagesScope ? ' · Saves as a new copy (open tab unchanged)' : ''}
                        </h4>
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
                        <div>
                          <label
                            htmlFor={`hez-email-filename-${activeTabId}`}
                            className="block text-xs font-semibold text-slate-700"
                          >
                            Filename
                          </label>
                          <p className="text-[11px] text-slate-500 leading-snug">
                            Visible to recipient &amp; saved on your PC.
                          </p>
                        </div>
                        <div className="relative">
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
                            className="w-full pl-3 pr-8 py-2 text-xs font-mono border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:border-blue-500 disabled:opacity-50"
                          />
                          <Pencil className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                        </div>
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
                        <div>
                          <span className="block text-xs font-semibold text-slate-700">
                            Save Folder
                          </span>
                          <p className="text-[11px] text-slate-500 leading-snug">
                            Private (recipient won&apos;t see it) — save where you can find it.
                          </p>
                        </div>

                        <div className="rounded-lg border border-slate-200 bg-slate-50/80 px-3 py-2.5">
                          {folderCrumbs.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1 text-xs">
                              {folderCrumbs.map((crumb, idx) => {
                                const isLast = idx === folderCrumbs.length - 1;
                                const isDownloads = crumb.label.trim().toLowerCase() === 'downloads';
                                return (
                                  <React.Fragment key={`${crumb.fullPath}-${idx}`}>
                                    {idx > 0 && (
                                      <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                    )}
                                    <button
                                      type="button"
                                      disabled={step2Busy}
                                      title="Click to save to this folder"
                                      onClick={() => void handleStep2SaveAsInDir(crumb.fullPath)}
                                      className={`transition-colors cursor-pointer disabled:opacity-50 ${
                                        isLast
                                          ? isDownloads
                                            ? 'px-2.5 py-0.5 rounded-full bg-amber-50 border border-amber-300 text-amber-800 font-bold hover:bg-amber-100'
                                            : 'px-2.5 py-0.5 rounded-full bg-blue-50 border border-blue-200 text-blue-800 font-bold hover:bg-blue-100'
                                          : isDownloads
                                          ? 'px-1.5 py-0.5 rounded text-amber-700 hover:bg-amber-50 hover:text-amber-900 font-semibold'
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
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className="text-[11px] font-mono tabular-nums text-slate-600 mr-1">
                                {formatMb(att.originalSizeBytes)}
                              </span>
                              <button
                                type="button"
                                disabled={step3Busy}
                                onClick={() => openAttachmentPreview('step3', att.id)}
                                title="Preview"
                                aria-label={`Preview ${att.name}`}
                                className="p-1 text-slate-500 hover:text-blue-700 rounded border border-slate-200 bg-white hover:bg-blue-50 hover:border-blue-200 transition-colors cursor-pointer disabled:opacity-40"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={step3Busy}
                                onClick={() => handleEditAttachment(att)}
                                aria-label={`Edit ${att.name}`}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-blue-700 rounded border border-slate-200 bg-white hover:bg-blue-50 hover:border-blue-200 transition-colors cursor-pointer disabled:opacity-40"
                              >
                                <Pencil className="w-3 h-3" />
                                <span>Edit</span>
                              </button>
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
                                      {formatMb(getTargetSizeBytes(tab.pdfBytes, tab.fileSizeBytes))}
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

                      {step3Notice && (
                        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                          <span>{step3Notice}</span>
                        </div>
                      )}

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
                          {/* Incompressible dominance warning (PDFs + pictures < 5 MB while total >= 20 MB) */}
                          {showIncompressibleDominanceWarning && (
                            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2 text-xs text-amber-950">
                              <div className="flex items-start gap-2">
                                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                                <div>
                                  <div className="font-semibold">
                                    Incompressible attachments are driving the total over 20.00 MB
                                  </div>
                                  <p className="text-[11px] text-amber-900/90 mt-0.5 leading-snug">
                                    Your PDFs and pictures total only{' '}
                                    {formatMb(losslessCompressibleBytes)}, so compression won&apos;t
                                    shrink these files:
                                  </p>
                                </div>
                              </div>
                              <div className="rounded border border-amber-200 bg-white/80 divide-y divide-amber-100">
                                {incompressibleAttachments.map((f) => (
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

                          {/* Top file list: incompressible first, pictures & PDFs with live original -> compressed MB */}
                          <div className="rounded-lg border border-slate-200 bg-white divide-y divide-slate-100">
                            {sortedStep4Attachments.map((att) => {
                              const pdfPreview = att.isPdf ? activePreviewResults[att.id] : undefined;
                              const isPic = !att.isPdf && isCompressibleImageFileName(att.name);
                              const imgPreview = isPic ? activePreviewImageResults[att.id] : undefined;
                              const displayName =
                                imgPreview && imgPreview.wasCompressed
                                  ? imgPreview.outputFileName
                                  : att.name;
                              return (
                                <div
                                  key={att.id}
                                  className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    {att.isPdf ? (
                                      <FileText className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                                    ) : isPic ? (
                                      <ImageIcon className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                    ) : (
                                      <FileIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                    )}
                                    <span className="truncate text-slate-800 font-medium">
                                      {displayName}
                                    </span>
                                  </div>
                                  <span className="font-mono tabular-nums text-[11px] text-slate-600 shrink-0">
                                    {att.isPdf && pdfPreview ? (
                                      <>
                                        <span className="text-slate-400">
                                          {formatMb(att.originalSizeBytes)}
                                        </span>{' '}
                                        →{' '}
                                        <span className="font-semibold text-slate-900">
                                          {formatMb(pdfPreview.compressedSize)}
                                        </span>
                                      </>
                                    ) : imgPreview && imgPreview.wasCompressed ? (
                                      <>
                                        <span className="text-slate-400">
                                          {formatMb(att.originalSizeBytes)}
                                        </span>{' '}
                                        →{' '}
                                        <span className="font-semibold text-slate-900">
                                          {formatMb(imgPreview.compressedSize)}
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
                                  data-search-target="email-compress-basic"
                                  onClick={() => {
                                    userPickedCompressionRef.current = true;
                                    setSelectedCompression('basic');
                                  }}
                                  className={`rounded-lg border p-3 transition-colors cursor-pointer ${
                                    isSelected
                                      ? 'border-blue-500 bg-blue-50/45 ring-2 ring-blue-500/25'
                                      : 'border-slate-200 bg-white hover:border-slate-300'
                                  }`}
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex items-start gap-2.5 min-w-0">
                                      <span
                                        aria-hidden="true"
                                        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 transition-colors ${
                                          isSelected
                                            ? 'border-blue-600 bg-blue-600'
                                            : 'border-slate-300 bg-white'
                                        }`}
                                      >
                                        {isSelected && (
                                          <span className="h-1.5 w-1.5 rounded-full bg-white" />
                                        )}
                                      </span>
                                      <div className="space-y-0.5 min-w-0">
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
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          openAttachmentPreview(
                                            'step4',
                                            sortedStep4Attachments[0]?.id ?? null,
                                            'basic'
                                          );
                                        }}
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 text-[11px] font-medium text-slate-700 cursor-pointer shrink-0"
                                      >
                                        <Eye className="w-3 h-3" />
                                        <span>Preview</span>
                                      </button>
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
                                  </div>

                                  <div className="mt-2 pl-6.5 flex items-center justify-between text-[11px] font-mono tabular-nums">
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
                                  data-search-target="email-compress-strong"
                                  onClick={() => {
                                    userPickedCompressionRef.current = true;
                                    setSelectedCompression('strong');
                                  }}
                                  className={`rounded-lg border p-3 transition-colors cursor-pointer ${
                                    isSelected
                                      ? 'border-blue-500 bg-blue-50/45 ring-2 ring-blue-500/25'
                                      : 'border-slate-200 bg-white hover:border-slate-300'
                                  }`}
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex items-start gap-2.5 min-w-0">
                                      <span
                                        aria-hidden="true"
                                        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 transition-colors ${
                                          isSelected
                                            ? 'border-blue-600 bg-blue-600'
                                            : 'border-slate-300 bg-white'
                                        }`}
                                      >
                                        {isSelected && (
                                          <span className="h-1.5 w-1.5 rounded-full bg-white" />
                                        )}
                                      </span>
                                      <div className="space-y-0.5 min-w-0">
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
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          openAttachmentPreview(
                                            'step4',
                                            sortedStep4Attachments[0]?.id ?? null,
                                            strongKeepColor === false
                                              ? 'strong-gray'
                                              : 'strong-color'
                                          );
                                        }}
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 text-[11px] font-medium text-slate-700 cursor-pointer shrink-0"
                                      >
                                        <Eye className="w-3 h-3" />
                                        <span>Preview</span>
                                      </button>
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
                                  </div>

                                  <div className="mt-2 pl-6.5 flex items-center justify-between text-[11px] font-mono tabular-nums">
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
                                      data-search-target="email-compress-grayscale"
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

                            {/* Don't compress — cloud upload (selectable card) */}
                            {(() => {
                              const isSelected = selectedCompression === 'cloud';
                              return (
                                <div
                                  onClick={() => {
                                    userPickedCompressionRef.current = true;
                                    setSelectedCompression('cloud');
                                  }}
                                  className={`rounded-lg border p-3 transition-colors cursor-pointer ${
                                    isSelected
                                      ? 'border-blue-500 bg-blue-50/45 ring-2 ring-blue-500/25'
                                      : recommendCloudUpload
                                      ? 'border-amber-300 bg-amber-50/35 hover:border-amber-400'
                                      : 'border-slate-200 bg-white hover:border-slate-300'
                                  }`}
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex items-start gap-2.5 min-w-0">
                                      <span
                                        aria-hidden="true"
                                        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 transition-colors ${
                                          isSelected
                                            ? 'border-blue-600 bg-blue-600'
                                            : 'border-slate-300 bg-white'
                                        }`}
                                      >
                                        {isSelected && (
                                          <span className="h-1.5 w-1.5 rounded-full bg-white" />
                                        )}
                                      </span>
                                      <div className="space-y-0.5 min-w-0">
                                        <div className="flex items-center gap-2 flex-wrap">
                                          <span className="text-xs font-semibold text-slate-900">
                                            Don&apos;t compress — I will upload to the cloud
                                          </span>
                                          {recommendCloudUpload && (
                                            <span
                                              className={`px-2 py-0.5 text-[10px] font-semibold rounded-full border ${
                                                isSelected
                                                  ? 'border-amber-300 bg-amber-100/90 text-amber-900'
                                                  : 'border-amber-300 bg-amber-100/80 text-amber-900'
                                              }`}
                                            >
                                              Recommended — file is over 25.00 MB
                                            </span>
                                          )}
                                        </div>
                                        <p className="text-[11px] text-slate-600">
                                          Keeps lossless quality ({formatMb(losslessTotalBytes)})
                                        </p>
                                      </div>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        openAttachmentPreview(
                                          'step4',
                                          sortedStep4Attachments[0]?.id ?? null,
                                          'original'
                                        );
                                      }}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 text-[11px] font-medium text-slate-700 cursor-pointer shrink-0"
                                    >
                                      <Eye className="w-3 h-3" />
                                      <span>Preview</span>
                                    </button>
                                  </div>
                                </div>
                              );
                            })()}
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
                        <div className="flex items-center gap-2 min-w-0">
                          <h4 className="text-sm font-semibold text-slate-900 truncate">
                            {isCloudUploadFinal
                              ? `Ready to Upload (${fileCount} ${fileCount === 1 ? 'file' : 'files'})`
                              : `Ready to Attach (${fileCount} ${fileCount === 1 ? 'file' : 'files'})`}
                          </h4>
                          {isStagingFinalAdditions && (
                            <span className="inline-flex items-center gap-1 text-[11px] text-blue-600 font-medium shrink-0">
                              <Loader2 className="w-3 h-3 animate-spin" />
                              Adding...
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {fileCount >= 2 && (
                            <span className="text-xs font-mono tabular-nums font-semibold text-slate-700">
                              Total: {formatMb(stagedTotalBytes)}
                            </span>
                          )}
                          {stagedFiles.length > 0 && (
                            <button
                              type="button"
                              disabled={isStagingFinalAdditions}
                              onClick={() => openAttachmentPreview('final', stagedFiles[0]?.id ?? null)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 text-[11px] font-medium text-slate-700 transition-colors cursor-pointer disabled:opacity-40"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>Preview</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Compact Monospace File Row(s) — plaintext trimmed folder + filename + MB */}
                      <div className="rounded-lg border border-slate-200 bg-slate-50 divide-y divide-slate-200/80 overflow-hidden">
                        {stagedFiles.map((f) => (
                          <div
                            key={f.id}
                            className="flex items-center justify-between gap-2.5 px-3 py-2 font-mono text-[11px]"
                          >
                            <span
                              className="text-slate-800 truncate select-all min-w-0"
                              title={f.displayPath}
                            >
                              {f.displayPath}
                            </span>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-slate-600 tabular-nums">
                                {formatMb(f.sizeBytes)}
                              </span>
                              <button
                                type="button"
                                onClick={() => openAttachmentPreview('final', f.id)}
                                title="Preview"
                                aria-label={`Preview ${f.name}`}
                                className="p-1 text-slate-500 hover:text-blue-700 rounded border border-slate-200 bg-white hover:bg-blue-50 hover:border-blue-200 transition-colors cursor-pointer font-sans"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>

                      {/* Option 1: Primary Email Action Button */}
                      <div className="space-y-1.5">
                        <div className="flex items-center">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-blue-50 text-blue-700 border border-blue-200">
                            Option 1
                          </span>
                        </div>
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
                      </div>

                      {/* Option 2: Drag Box (onMouseDown + 5px threshold, NO HTML5 draggable) */}
                      <div className="space-y-1.5">
                        <div className="flex items-center">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-slate-100 text-slate-700 border border-slate-200">
                            Option 2
                          </span>
                        </div>
                        <div
                          onMouseDown={handleDragBoxMouseDown}
                          onDragStart={(e) => {
                            isDraggingOutRef.current = true;
                            setIsDraggingOut(true);
                            e.dataTransfer?.setData(INTERNAL_ATTACHMENT_DRAG_SENTINEL, '1');
                            if (canDesktopDrag) {
                              e.preventDefault();
                            }
                          }}
                          onDragEnd={() => {
                            lastDragOutEndAtRef.current = Date.now();
                            isDraggingOutRef.current = false;
                            setIsDraggingOut(false);
                          }}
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
                              {isCloudUploadFinal
                                ? fileCount === 1
                                  ? 'Drag this file onto Google Drive, OneDrive, or any website to upload.'
                                  : `Drag these ${fileCount} files onto Google Drive, OneDrive, or any website to upload.`
                                : `If your email draft is visible on screen: Click this text and drag onto the email draft to attach ${fileCount} ${
                                    fileCount === 1 ? 'file' : 'files'
                                  }.`}
                            </span>
                          </div>
                          <p className="mt-1 text-[11px] text-slate-500">
                            {isCloudUploadFinal
                              ? 'You can also drop it into Windows Explorer or any desktop app.'
                              : 'Also works for uploading files to websites/cloud.'}
                          </p>
                        </div>
                      </div>

                      {/* Save Compressed Copy Banner — ONLY if Basic/Strong compression was run */}
                      {hasLossyCompressedOutput && (
                        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 flex items-center justify-between gap-3">
                          <p className="text-[11px] text-slate-700 leading-snug">
                            {lossyOutputHasSavedLocation
                              ? "The uncompressed file is saved at the location above; if you'd like the compressed (uneditable) file saved, click here before closing."
                              : "The uncompressed file has not been saved to disk; if you'd like the compressed (uneditable) file saved, click here before closing."}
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
              (step === 1 && step1HasPreselection && !showAllSettings) ||
              step === 2 ||
              step === 'final' ||
              (step === 4 && losslessState.status === 'done') ||
              showAllSettings) && (
              <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-2.5 border-t border-slate-200 bg-slate-50">
                <div className="shrink-0">
                  {showBackButton && (
                    <button
                      type="button"
                      disabled={isAnyBlockingWork}
                      onClick={handleBack}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium text-slate-700 hover:bg-slate-200/70 transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>Back</span>
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2 flex-wrap justify-end">
                  {showAllSettings && (
                    <button
                      type="button"
                      onClick={() => setShowAllSettings(false)}
                      className="px-4 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                    >
                      Done Reviewing
                    </button>
                  )}

                  {!showAllSettings && step === 1 && step1HasPreselection && (
                    <button
                      type="button"
                      onClick={handleStep1ContinuePreselected}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <span>Continue</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}

                  {!showAllSettings && step === 2 && editingExternalAttachment && (
                    <button
                      type="button"
                      onClick={handleStep2SaveExternalEdit}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Save Changes</span>
                    </button>
                  )}

                  {!showAllSettings && step === 2 && !editingExternalAttachment && (
                    <>
                      {!isCleanSavedAllPages && !step2SavedReadyToContinue && (
                        <button
                          type="button"
                          disabled={step2Busy}
                          onClick={() => void handleStep2ContinueWithoutSaving()}
                          className="text-[11px] text-slate-500 hover:text-slate-800 underline underline-offset-2 cursor-pointer disabled:opacity-40 whitespace-nowrap mr-1"
                        >
                          Continue without saving to disk
                        </button>
                      )}

                      {step2SavedReadyToContinue ? (
                        <>
                          <button
                            type="button"
                            disabled={step2Busy}
                            onClick={() => void handleStep2SaveAsInDir()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                          >
                            <FolderOpen className="w-3.5 h-3.5 text-slate-600" />
                            <span>Pick Folder</span>
                          </button>
                          <button
                            type="button"
                            disabled={step2Busy}
                            onClick={() => void handleStep2Save()}
                            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                          >
                            <span>Continue</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        </>
                      ) : isCleanSavedAllPages ? (
                        <>
                          <button
                            type="button"
                            disabled={step2Busy}
                            onClick={() => void handleStep2SaveAsInDir()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                          >
                            <FolderOpen className="w-3.5 h-3.5 text-slate-600" />
                            <span>Pick Folder</span>
                          </button>
                          <button
                            type="button"
                            disabled={step2Busy}
                            onClick={() => void handleStep2ContinueWithoutSaving()}
                            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                          >
                            <span>Continue</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        </>
                      ) : isExtractedOrUntitled && !overwriteTargetPath ? (
                        <>
                          <button
                            type="button"
                            disabled={step2Busy}
                            onClick={() => void handleStep2Save()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                          >
                            {step2Busy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Save className="w-3.5 h-3.5 text-slate-600" />
                            )}
                            <span>Save</span>
                          </button>
                          <button
                            type="button"
                            disabled={step2Busy}
                            onClick={() => void handleStep2SaveAsInDir()}
                            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                          >
                            <FolderOpen className="w-3.5 h-3.5" />
                            <span>Pick Name &amp; Folder</span>
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={step2Busy}
                            onClick={() => void handleStep2SaveAsInDir()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                          >
                            <FolderOpen className="w-3.5 h-3.5 text-slate-600" />
                            <span>Pick Folder</span>
                          </button>
                          <button
                            type="button"
                            disabled={step2Busy}
                            onClick={() => void handleStep2Save()}
                            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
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
                        </>
                      )}
                    </>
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
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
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
                      className="px-4 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                    >
                      Done
                    </button>
                  )}
                </div>
              </div>
            )}
            <UiSnapTouchSeams touchingEdges={modalTouchingEdges} />
            <ModalResizeHandles
              onResizePointerDown={handleResizePointerDown}
              onDoubleClickReset={resetSize}
              label="Resize Email & Compress PDF"
            />
        </div>
      )}
    </OverlayPortal>
    {previewState && (
      <AttachmentPreviewModal
        key={`attachment-preview-${activeTabId}`}
        isOpen={isVisible && Boolean(previewState)}
        source={previewState.source}
        items={previewItems}
        initialItemId={previewState.initialItemId}
        initialTier={previewState.initialTier}
        tierTotals={previewState.source === 'step4' ? previewTierTotals : undefined}
        pageCacheBudgetMb={pageCacheBudgetMb}
        cachedDocRef={previewDocCacheRef}
        onRequestTierCompute={handleRequestPreviewTierCompute}
        onUseCompressionTier={
          previewState.source === 'step4' ? handleUsePreviewCompressionTier : undefined
        }
        onClose={() => setPreviewState(null)}
      />
    )}
    </>
  );
};
