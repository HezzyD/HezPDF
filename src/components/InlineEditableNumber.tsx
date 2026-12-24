import React, { useEffect, useRef, useState } from 'react';

export function formatTrimmedNumber(value: number, decimals = 3): string {
  if (!Number.isFinite(value)) return '0';
  const factor = Math.pow(10, Math.max(0, decimals));
  const rounded = Math.round(value * factor) / factor;
  // Normalize -0 to 0
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

export interface InlineEditableNumberProps {
  value: number;
  min: number;
  max: number;
  onChange: (nextValue: number) => void;
  /** Optional display prefix, e.g. '' */
  prefix?: string;
  /** Optional display suffix, e.g. '%', ' pt', ' px', 'x' */
  suffix?: string;
  /** Max decimal places (default 3, no forced trailing zeros; use 0 for integers) */
  decimals?: number;
  /** Custom display string when not editing */
  formatDisplay?: (value: number) => string;
  /** Disabled state — renders plain non-interactive readout */
  disabled?: boolean;
  /** Visual classes matching the original static readout span */
  className?: string;
  /** Accessible label for the inline input */
  ariaLabel?: string;
  /** Tooltip when hovering the readout */
  title?: string;
}

export const InlineEditableNumber: React.FC<InlineEditableNumberProps> = ({
  value,
  min,
  max,
  onChange,
  prefix = '',
  suffix = '',
  decimals = 3,
  formatDisplay,
  disabled = false,
  className = '',
  ariaLabel,
  title,
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string>(() => formatTrimmedNumber(value, decimals));
  const inputRef = useRef<HTMLInputElement | null>(null);
  const cancelRef = useRef(false);

  useEffect(() => {
    if (!editing) {
      setDraft(formatTrimmedNumber(value, decimals));
    }
  }, [value, decimals, editing]);

  useEffect(() => {
    if (disabled && editing) {
      setEditing(false);
    }
  }, [disabled, editing]);

  useEffect(() => {
    if (!editing) return;
    const inputEl = inputRef.current;
    if (!inputEl) return;
    inputEl.focus();
    window.requestAnimationFrame(() => {
      if (document.activeElement === inputEl) {
        inputEl.select();
      }
    });
  }, [editing]);

  const startEditing = () => {
    if (disabled) return;
    cancelRef.current = false;
    setDraft(formatTrimmedNumber(value, decimals));
    setEditing(true);
  };

  const commitDraft = (raw: string) => {
    const cleaned = raw
      .trim()
      .replace(/^\s*(?:max|cur)\s+/i, '')
      .replace(/\s*(?:%|pt|px|mb|gb|x)\s*$/i, '')
      .trim();
    const parsed = cleaned === '' ? NaN : Number(cleaned);
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(min, Math.min(max, parsed));
      const factor = Math.pow(10, Math.max(0, decimals));
      const rounded = Math.round(clamped * factor) / factor;
      const normalized = Object.is(rounded, -0) ? 0 : rounded;
      if (normalized !== value) {
        onChange(normalized);
      }
      setDraft(formatTrimmedNumber(normalized, decimals));
    } else {
      setDraft(formatTrimmedNumber(value, decimals));
    }
  };

  if (editing && !disabled) {
    return (
      <input
        ref={inputRef}
        type="text"
        inputMode={decimals === 0 ? 'numeric' : 'decimal'}
        aria-label={ariaLabel}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setEditing(false);
          if (cancelRef.current) {
            cancelRef.current = false;
            setDraft(formatTrimmedNumber(value, decimals));
            return;
          }
          commitDraft(draft);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            cancelRef.current = false;
            commitDraft(draft);
            setEditing(false);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            cancelRef.current = true;
            setDraft(formatTrimmedNumber(value, decimals));
            setEditing(false);
          }
        }}
        className={`ribbon-seamless-input inline-block bg-transparent border-0 outline-none p-0 m-0 ring-1 ring-blue-500/60 rounded-[2px] ${className}`}
      />
    );
  }

  const displayText = formatDisplay
    ? formatDisplay(value)
    : `${prefix}${formatTrimmedNumber(value, decimals)}${suffix}`;

  return (
    <span
      role={disabled ? undefined : 'button'}
      tabIndex={disabled ? undefined : 0}
      title={disabled ? undefined : title || 'Click to type a value'}
      onClick={(e) => {
        if (disabled) return;
        e.stopPropagation();
        startEditing();
      }}
      onKeyDown={(e) => {
        if (disabled) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          startEditing();
        }
      }}
      className={`${className} ${disabled ? '' : 'cursor-text'}`}
    >
      {displayText}
    </span>
  );
};
