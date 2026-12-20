export interface FolderCrumb {
  label: string;
  fullPath: string;
}

/**
 * Extracts the parent directory from a file path, cleanly handling both
 * Windows ("\") and POSIX ("/") path separators.
 */
export function dirnameFromPath(filePath?: string | null): string | undefined {
  if (!filePath || typeof filePath !== 'string') return undefined;
  let trimmed = filePath.trim();
  if (!trimmed) return undefined;

  // Strip trailing separators unless this is a root path (e.g. "/" or "C:\")
  while (trimmed.length > 1 && (trimmed.endsWith('/') || trimmed.endsWith('\\'))) {
    if (/^[a-zA-Z]:[\\/]$/.test(trimmed)) break;
    trimmed = trimmed.slice(0, -1);
  }

  const lastFwd = trimmed.lastIndexOf('/');
  const lastBack = trimmed.lastIndexOf('\\');
  const lastSep = Math.max(lastFwd, lastBack);
  if (lastSep < 0) return undefined;

  // POSIX root: "/file.pdf" -> "/"
  if (lastSep === 0) {
    return trimmed[0];
  }

  // Windows drive root: "C:\file.pdf" -> "C:\"
  if (lastSep === 2 && /^[a-zA-Z]:/.test(trimmed)) {
    return trimmed.slice(0, 3);
  }

  const dir = trimmed.slice(0, lastSep);
  return dir || undefined;
}

export function joinFolderAndFile(folder: string, fileName: string): string {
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
export function buildFolderCrumbs(dirPath?: string | null): FolderCrumb[] {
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
  let acc = '';
  for (let i = 0; i < segments.length; i++) {
    acc = isAbsPosix ? `${acc}/${segments[i]}` : i === 0 ? segments[i] : `${acc}/${segments[i]}`;
    crumbs.push({ label: segments[i], fullPath: acc });
  }
  return crumbs;
}

function isTemporaryFolderPath(rawPath: string): boolean {
  const normalized = rawPath.trim();
  if (!normalized) return false;
  return (
    /%temp%/i.test(normalized) ||
    /(?:^|[\\/])temp(?:[\\/]|$)/i.test(normalized) ||
    /(?:^|[\\/])tmp(?:[\\/]|$)/i.test(normalized) ||
    /appdata[\\/]local[\\/]temp/i.test(normalized) ||
    /\/var\/folders\//i.test(normalized) ||
    /hezpdf[-_]email/i.test(normalized)
  );
}

/**
 * Formats a file path's parent folder into novice-friendly folder crumbs
 * (never repeating the filename).
 * Example: `C:\Users\Alex\Downloads\Plans\File.pdf` -> `{ crumbs: ['Downloads', 'Plans'], isUnsaved: false, label: 'Downloads › Plans' }`
 */
export function formatFriendlyParentFolder(
  filePath?: string | null
): { crumbs: string[]; isUnsaved: boolean; label: string } {
  const trimmed = typeof filePath === 'string' ? filePath.trim() : '';
  if (!trimmed) {
    return { crumbs: [], isUnsaved: true, label: 'Unsaved document' };
  }

  if (isTemporaryFolderPath(trimmed)) {
    return { crumbs: [], isUnsaved: false, label: 'Temporary copy' };
  }

  const parentDir = dirnameFromPath(trimmed);
  if (!parentDir) {
    return { crumbs: [], isUnsaved: true, label: 'Unsaved document' };
  }

  if (isTemporaryFolderPath(parentDir)) {
    return { crumbs: [], isUnsaved: false, label: 'Temporary copy' };
  }

  const crumbs = buildFolderCrumbs(parentDir).map((c) => c.label);
  if (crumbs.length === 0) {
    return { crumbs: [], isUnsaved: true, label: 'Unsaved document' };
  }

  return {
    crumbs,
    isUnsaved: false,
    label: crumbs.join(' › '),
  };
}
