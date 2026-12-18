import type { DesktopPageLink } from './desktopBridge';

const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;
const CONTROL_CHAR_GLOBAL_REGEX = /[\u0000-\u001F\u007F]+/g;
const ALLOWED_SCHEME_PREFIX_REGEX = /^(https?:\/\/|mailto:)/i;
const SCHEME_EXTRACT_REGEX = /^([a-zA-Z][a-zA-Z0-9+.-]*:)/;

export function isUriPageLink(
  link: DesktopPageLink | null | undefined
): link is DesktopPageLink & { kind: 'uri'; uri: string } {
  return Boolean(
    link && link.kind === 'uri' && typeof link.uri === 'string' && link.uri.trim().length > 0
  );
}

export function isGotoPageLink(
  link: DesktopPageLink | null | undefined
): link is DesktopPageLink & { targetPage: number } {
  return Boolean(
    link &&
      (link.kind === undefined || link.kind === 'goto') &&
      typeof link.targetPage === 'number' &&
      Number.isFinite(link.targetPage) &&
      link.targetPage >= 1
  );
}

/**
 * Strictly allows only https://, http://, or mailto: URIs (case-insensitive, trimmed, no control chars).
 */
export function isAllowedExternalUri(uri: string): boolean {
  if (typeof uri !== 'string') return false;
  const trimmed = uri.trim();
  if (!trimmed || CONTROL_CHAR_REGEX.test(trimmed)) return false;
  if (!ALLOWED_SCHEME_PREFIX_REGEX.test(trimmed)) return false;

  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (proto === 'https:' || proto === 'http:') {
      return Boolean(parsed.hostname && parsed.hostname.length > 0);
    }
    if (proto === 'mailto:') {
      const rest = trimmed.slice('mailto:'.length).trim();
      return rest.length > 0;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Extracts a short, safe scheme label such as 'file:', 'javascript:', 'data:', or 'unknown'.
 */
export function getUriSchemeLabel(uri: string): string {
  if (typeof uri !== 'string') return 'unknown';
  const cleaned = uri.replace(CONTROL_CHAR_GLOBAL_REGEX, '').trim();
  if (!cleaned) return 'unknown';
  const match = SCHEME_EXTRACT_REGEX.exec(cleaned);
  if (match && match[1]) {
    return match[1].toLowerCase();
  }
  return 'unknown';
}

/**
 * Strips ASCII control characters for safe plain-text display in modals/labels.
 */
export function sanitizeUriForPlainTextDisplay(uri: string): string {
  if (typeof uri !== 'string') return '';
  return uri.replace(CONTROL_CHAR_GLOBAL_REGEX, ' ').trim();
}

/**
 * Formats an external URI for instant hover pills:
 * - Allowed http(s): "↗ <host><shortPath>" (max ~48 chars)
 * - Allowed mailto:  "↗ <email>" (max ~48 chars)
 * - Blocked URI:     "Blocked link (<scheme>)"
 */
export function formatUriHoverLabel(uri: string): string {
  const MAX_LEN = 48;
  const truncate = (text: string): string =>
    text.length <= MAX_LEN ? text : `${text.slice(0, MAX_LEN - 1)}…`;

  if (!isAllowedExternalUri(uri)) {
    const scheme = getUriSchemeLabel(uri);
    return `Blocked link (${scheme})`;
  }

  const trimmed = uri.trim();
  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (proto === 'mailto:') {
      const target = trimmed.slice('mailto:'.length).split('?')[0].trim();
      return truncate(`↗ ${target || trimmed}`);
    }
    const host = parsed.host;
    const rawPath =
      parsed.pathname && parsed.pathname !== '/'
        ? `${parsed.pathname}${parsed.search || ''}`
        : parsed.search || '';
    return truncate(`↗ ${host}${rawPath}`);
  } catch {
    return truncate(`↗ ${sanitizeUriForPlainTextDisplay(trimmed)}`);
  }
}
